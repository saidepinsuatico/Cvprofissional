// server.js
require('dotenv').config(); // <-- ADICIONADO

const express = require('express');
const puppeteer = require('puppeteer');
const cors = require('cors');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

// Tentar importar database.js (se existir)
let db;
try {
    db = require('./database');
    console.log('✅ Banco de dados conectado via database.js');
} catch (e) {
    console.log('ℹ️ database.js não encontrado, usando arquivo JSON simulado.');
    db = null;
}

const app = express();
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));

// ==================== Simulação de banco de dados (fallback) ====================
const PAYMENTS_FILE = path.join(__dirname, 'payments.json');
if (!fs.existsSync(PAYMENTS_FILE)) {
    fs.writeFileSync(PAYMENTS_FILE, JSON.stringify({}));
}

function readPayments() {
    if (db && typeof db.getPayments === 'function') return db.getPayments();
    return JSON.parse(fs.readFileSync(PAYMENTS_FILE, 'utf8'));
}

function writePayments(data) {
    if (db && typeof db.savePayments === 'function') return db.savePayments(data);
    fs.writeFileSync(PAYMENTS_FILE, JSON.stringify(data, null, 2));
}

// ==================== Configuração do email (Nodemailer) ====================
let transporter;
try {
    transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS
        }
    });
    console.log('✅ Configuração de email carregada.');
} catch (error) {
    console.error('❌ Erro na configuração de email:', error.message);
}

// ==================== Gerar referência única ====================
function generateReference() {
    const date = new Date();
    const dateStr = `${date.getFullYear()}${(date.getMonth()+1).toString().padStart(2,'0')}${date.getDate().toString().padStart(2,'0')}`;
    const random = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `CV-${dateStr}-${random}`;
}

// ==================== Rota para gerar PDF ====================
app.post('/generate-pdf', async (req, res) => {
    try {
        const { html, paymentReference } = req.body;
        if (!html) {
            return res.status(400).send('HTML não fornecido');
        }

        // Verificar pagamento (se referência for fornecida)
        if (paymentReference) {
            const payments = readPayments();
            if (!payments[paymentReference] || payments[paymentReference].status !== 'confirmed') {
                return res.status(402).json({ error: 'Pagamento não confirmado.' });
            }
        }

        const browser = await puppeteer.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox'],
            userDataDir: './temp-puppeteer-' + Date.now()
        });

        const page = await browser.newPage();
        await page.setDefaultNavigationTimeout(60000);
        await page.setContent(html, { waitUntil: 'domcontentloaded' });
        await new Promise(resolve => setTimeout(resolve, 1000));

        const pdf = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' },
            preferCSSPageSize: true
        });

        await browser.close();

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="cv.pdf"',
            'Content-Length': pdf.length
        });
        res.send(pdf);
    } catch (error) {
        console.error('Erro ao gerar PDF:', error);
        res.status(500).send('Erro interno ao gerar PDF');
    }
});

// ==================== Rotas de pagamento ====================

// Iniciar pagamento: gera referência e retorna instruções
app.post('/initiate-payment', (req, res) => {
    const reference = generateReference();
    const payments = readPayments();
    payments[reference] = {
        status: 'pending',
        createdAt: new Date().toISOString(),
        amount: 300,
        methods: {
            eMola: '+258 86 459 2018',
            mPesa: '+258 84 947 7680',
            bim: '986030221'
        },
        accountName: 'Saide Pinsuático Aly',
        instructions: 'Efectue o pagamento de 300,00 MT para uma das contas acima. Depois volte e insira o código de confirmação recebido.'
    };
    writePayments(payments);
    res.json({
        success: true,
        reference,
        amount: 300,
        methods: payments[reference].methods,
        accountName: payments[reference].accountName,
        instructions: payments[reference].instructions
    });
});

// Confirmar pagamento (apenas regista o código, não confirma automaticamente)
app.post('/confirm-payment', async (req, res) => {
    const { reference, confirmationCode } = req.body;
    if (!reference || !confirmationCode) {
        return res.status(400).json({ success: false, error: 'Referência e código são obrigatórios.' });
    }

    const payments = readPayments();
    if (!payments[reference]) {
        return res.status(404).json({ success: false, error: 'Referência não encontrada.' });
    }

    if (payments[reference].status === 'confirmed') {
        return res.json({ success: true, message: 'Pagamento já confirmado.' });
    }

    // Guarda o código
    payments[reference].confirmationCode = confirmationCode;
    payments[reference].submittedAt = new Date().toISOString();
    writePayments(payments);

    // Enviar email para o administrador (se transporter configurado)
    if (transporter) {
        try {
            await transporter.sendMail({
                from: process.env.EMAIL_USER,
                to: process.env.EMAIL_USER, // ou pinsuaticoaly@gmail.com se preferir
                subject: 'Novo código de pagamento',
                html: `
                    <h2>Novo código de pagamento recebido</h2>
                    <p><strong>Referência:</strong> ${reference}</p>
                    <p><strong>Código:</strong> ${confirmationCode}</p>
                    <p><strong>Data:</strong> ${new Date().toLocaleString('pt-PT')}</p>
                    <p>Acesse o <a href="http://localhost:3001/admin.html">painel administrativo</a> para confirmar.</p>
                `
            });
            console.log('Email enviado para o administrador.');
        } catch (emailError) {
            console.error('Erro ao enviar email:', emailError);
        }
    } else {
        console.log('Email não configurado. Código registado sem notificação.');
    }

    res.json({ success: true, message: 'Código recebido. Aguarde confirmação do administrador.' });
});

// Verificar status do pagamento
app.get('/payment-status/:reference', (req, res) => {
    const { reference } = req.params;
    const payments = readPayments();
    if (!payments[reference]) {
        return res.status(404).json({ success: false, error: 'Referência não encontrada.' });
    }
    res.json({
        success: true,
        status: payments[reference].status,
        reference
    });
});

// ==================== Rotas administrativas ====================
const ADMIN_KEY = process.env.ADMIN_KEY || 'admin123';

function checkAdmin(req, res, next) {
    const adminKey = req.headers['x-admin-key'] || req.query.adminKey;
    if (adminKey !== ADMIN_KEY) {
        return res.status(401).json({ error: 'Não autorizado' });
    }
    next();
}

app.get('/admin/payments', checkAdmin, (req, res) => {
    const payments = readPayments();
    res.json({ success: true, payments });
});

app.post('/admin/confirm', checkAdmin, (req, res) => {
    const { reference } = req.body;
    if (!reference) {
        return res.status(400).json({ error: 'Referência não fornecida' });
    }

    const payments = readPayments();
    if (!payments[reference]) {
        return res.status(404).json({ error: 'Referência não encontrada' });
    }

    payments[reference].status = 'confirmed';
    payments[reference].confirmedAt = new Date().toISOString();
    payments[reference].confirmedBy = 'admin';
    writePayments(payments);

    res.json({ success: true, message: 'Pagamento confirmado com sucesso' });
});

app.post('/admin/login', (req, res) => {
    const { key } = req.body;
    if (key === ADMIN_KEY) {
        res.json({ success: true, token: 'admin-token' });
    } else {
        res.status(401).json({ error: 'Chave inválida' });
    }
});

// ==================== Rota para corretor ortográfico ====================
app.post('/check-grammar', async (req, res) => {
    try {
        const { text } = req.body;
        const response = await fetch('https://api.languagetool.org/v2/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ text, language: 'pt-PT', enabledOnly: 'false' })
        });
        const data = await response.json();
        const errors = data.matches.filter(match =>
            match.rule.issueType === 'misspelling' || match.rule.category.id === 'GRAMMAR'
        );
        res.json({
            success: true,
            errors: errors.map(e => ({
                message: e.message,
                offset: e.offset,
                length: e.length,
                replacements: e.replacements.map(r => r.value),
                context: e.context.text
            }))
        });
    } catch (error) {
        console.error('Erro no corretor:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ==================== Rota para insights de mercado ====================
app.get('/market-insights', async (req, res) => {
    try {
        const mockData = {
            totalJobs: 150,
            topSkills: [
                { skill: 'Excel Avançado', count: 85, percentage: '56.7' },
                { skill: 'Gestão de Projetos', count: 72, percentage: '48.0' },
                { skill: 'SAGE', count: 60, percentage: '40.0' },
                { skill: 'Comunicação', count: 58, percentage: '38.7' },
                { skill: 'Monitoria e Avaliação', count: 45, percentage: '30.0' },
                { skill: 'Vendas', count: 42, percentage: '28.0' },
                { skill: 'Marketing Digital', count: 38, percentage: '25.3' },
                { skill: 'Inglês', count: 35, percentage: '23.3' },
                { skill: 'Liderança', count: 30, percentage: '20.0' },
                { skill: 'Análise de Dados', count: 25, percentage: '16.7' }
            ],
            seniority: { junior: 45, mid: 60, senior: 45 },
            lastUpdate: new Date().toISOString()
        };
        res.json({ success: true, data: mockData });
    } catch (error) {
        console.error('Erro ao obter insights:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ==================== Rota para análise avançada ====================
app.post('/advanced-analysis', async (req, res) => {
    try {
        const { profile, jobDescription } = req.body;

        // Extrair requisitos da vaga
        const requirements = extractRequirements(jobDescription);

        // Calcular anos de experiência
        const yearsOfExperience = calculateTotalYears(profile.experience) || 0;
        const requiredYears = extractYearsRequirement(jobDescription) || 0;
        const experienceMatch = evaluateExperienceMatch(yearsOfExperience, requiredYears);

        // Análise de skills
        const profileSkills = (profile.skills || '').split(',').map(s => s.trim().toLowerCase()).filter(s => s);
        const requiredSkills = requirements.technical;
        const matchedSkills = requiredSkills.filter(s =>
            profileSkills.some(ps => ps.includes(s) || s.includes(ps))
        );
        const missingSkills = requiredSkills.filter(s =>
            !profileSkills.some(ps => ps.includes(s) || s.includes(ps))
        );

        // Análise de formação
        const educationMatch = evaluateEducation(profile.education || [], requirements.education);

        // Gerar recomendações
        const recommendations = generateRecommendations({
            experienceMatch,
            matchedSkills,
            missingSkills,
            educationMatch,
            profile,
            requirements
        });

        // Calcular pontuação geral
        const score = calculateOverallScore({
            experienceMatch,
            matchedSkills,
            educationMatch,
            requiredSkills
        });

        res.json({
            success: true,
            score: score,
            details: {
                experience: experienceMatch,
                skills: { matched: matchedSkills, missing: missingSkills },
                education: educationMatch,
                yearsOfExperience,
                requiredYears
            },
            recommendations
        });

    } catch (error) {
        console.error('Erro na análise avançada:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ==================== Funções auxiliares para análise ====================
function extractRequirements(jobText) {
    const technical = [], education = [], soft = [];
    const techKeywords = [
        'excel', 'sage', 'python', 'java', 'javascript', 'html', 'css', 'sql',
        'gestão', 'finanças', 'vendas', 'marketing', 'contabilidade', 'recursos humanos',
        'project management', 'monitoria', 'avaliação', 'análise de dados', 'power bi',
        'word', 'powerpoint', 'outlook', 'photoshop', 'illustrator', 'solidworks',
        'autocad', 'revit', 'microsoft office', 'gestão de projetos', 'liderança'
    ];
    const educationKeywords = ['licenciatura', 'mestrado', 'bacharelato', 'ensino', 'curso', 'formação', 'superior'];
    const softKeywords = ['comunicação', 'liderança', 'equipa', 'proatividade', 'organização', 'resiliência', 'trabalho em equipa'];
    const text = jobText.toLowerCase();
    techKeywords.forEach(k => { if (text.includes(k)) technical.push(k); });
    educationKeywords.forEach(k => { if (text.includes(k)) education.push(k); });
    softKeywords.forEach(k => { if (text.includes(k)) soft.push(k); });
    return { technical: [...new Set(technical)], education: [...new Set(education)], soft: [...new Set(soft)] };
}

function calculateTotalYears(experiences) {
    if (!Array.isArray(experiences) || experiences.length === 0) return 0;
    let total = 0;
    experiences.forEach(exp => {
        if (exp.startDate && exp.endDate) {
            const parseDate = (dateStr) => {
                if (!dateStr) return null;
                if (dateStr.includes('/')) {
                    const [month, year] = dateStr.split('/');
                    return new Date(parseInt(year), parseInt(month) - 1, 1);
                } else if (dateStr.length === 4 && !isNaN(dateStr)) {
                    return new Date(parseInt(dateStr), 0, 1);
                } else if (dateStr.toLowerCase() === 'actual') {
                    return new Date();
                } else {
                    return new Date(dateStr);
                }
            };
            const start = parseDate(exp.startDate);
            const end = exp.endDate.toLowerCase() === 'actual' ? new Date() : parseDate(exp.endDate);
            if (start && end && !isNaN(start) && !isNaN(end)) {
                const diffMs = end - start;
                const years = diffMs / (1000 * 60 * 60 * 24 * 365.25);
                if (!isNaN(years)) total += Math.max(0, years);
            }
        }
    });
    return Math.round(total * 10) / 10;
}

function extractYearsRequirement(jobText) {
    const match = jobText.match(/(\d+)[-\s]*(?:anos?|years?)/i);
    return match ? parseInt(match[1]) : 0;
}

function evaluateExperienceMatch(years, required) {
    if (required === 0) return { score: 100, message: 'Sem requisito mínimo de experiência' };
    if (years >= required) return { score: 100, message: `Experiência superior ao requisito (${years} anos)` };
    if (years >= required * 0.7) return { score: 70, message: `Experiência próxima do requisito (${years}/${required} anos)` };
    return { score: 30, message: `Experiência abaixo do recomendado (${years}/${required} anos)` };
}

function evaluateEducation(education, required) {
    if (required.length === 0) return { score: 100, message: 'Sem requisito específico de formação' };
    const levels = { 'doutoramento': 4, 'mestrado': 3, 'licenciatura': 2, 'ensino médio': 1, 'ensino básico': 0 };
    let maxLevel = 0;
    education.forEach(edu => {
        const level = levels[edu.level?.toLowerCase()] || 0;
        if (level > maxLevel) maxLevel = level;
    });
    if (maxLevel >= 2) return { score: 100, message: 'Formação superior adequada' };
    if (maxLevel >= 1) return { score: 60, message: 'Formação básica, pode complementar' };
    return { score: 20, message: 'Formação abaixo do esperado' };
}

function generateRecommendations(data) {
    const recs = [];
    if (data.missingSkills.length > 0) recs.push(`Adiciona estas skills ao teu CV: ${data.missingSkills.slice(0, 3).join(', ')}`);
    if (data.experienceMatch.score < 70) recs.push(`Destaca projetos onde usaste competências de liderança ou gestão para compensar a experiência.`);
    if (data.matchedSkills.length > 0) recs.push(`Na carta de apresentação, enfatiza a tua experiência com: ${data.matchedSkills.slice(0, 3).join(', ')}.`);
    if (data.requirements?.soft?.length > 0) recs.push(`A vaga valoriza soft skills como ${data.requirements.soft.slice(0, 2).join(', ')}. Dá exemplos concretos no CV.`);
    return recs;
}

function calculateOverallScore({ experienceMatch, matchedSkills, educationMatch, requiredSkills }) {
    const weights = { experience: 0.4, skills: 0.4, education: 0.2 };
    const totalRequired = requiredSkills.length || 1;
    const skillsScore = (matchedSkills.length / totalRequired) * 100;
    return Math.round(
        experienceMatch.score * weights.experience +
        Math.min(skillsScore, 100) * weights.skills +
        educationMatch.score * weights.education
    );
}

// ==================== Iniciar servidor ====================
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`✅ Servidor backend rodando na porta ${PORT}`);
});