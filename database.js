// database.js
// database.js
// Simulação de banco de dados – adapte conforme sua implementação real
const payments = {};

function getPayments() {
    return payments;
}

function savePayments(data) {
    Object.assign(payments, data);
}

module.exports = { getPayments, savePayments };
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'payments.db');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Erro ao abrir base de dados:', err.message);
    } else {
        console.log('Conectado à base de dados SQLite.');
        // Criar tabela de pagamentos se não existir
        db.run(`CREATE TABLE IF NOT EXISTS payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reference TEXT UNIQUE NOT NULL,
            status TEXT DEFAULT 'pending',
            amount INTEGER DEFAULT 300,
            method TEXT,
            transactionCode TEXT,
            confirmedBy TEXT,
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
            confirmedAt DATETIME
        )`);
    }
});


module.exports = db;