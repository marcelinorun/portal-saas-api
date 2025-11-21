/* ======================================================
   API HL TECH SAAS - v18.0 (Final Integrado + Financeiro)
   ====================================================== */

// --- 1. IMPORTAÇÕES ---
require('dotenv').config(); 
const express = require('express');
const mysql = require('mysql2/promise'); 
const cors = require('cors');
const multer = require('multer'); 
const path = require('path');     
const fs = require('fs'); 
const puppeteer = require('puppeteer'); 
const bcrypt = require('bcryptjs'); 
const jwt = require('jsonwebtoken'); 

// --- 2. CONFIGURAÇÕES PRINCIPAIS ---
const app = express();
app.use(cors()); 
// (v16.0) Aumenta o limite do JSON para aceitar imagens Base64 (importante para assinaturas)
app.use(express.json({ limit: '10mb' })); 

// --- 3. CONFIGURAÇÃO DO BANCO DE DADOS ---
const pool = mysql.createPool({
    host: '127.0.0.1',       
    user: 'hltech_user',     
    password: process.env.DB_PASSWORD, 
    database: 'hltech_saas', 
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    flags: ['-FOREIGN_KEY_CHECKS'] 
});
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
    console.error("ERRO FATAL: JWT_SECRET não definida no arquivo .env");
    process.exit(1);
}

// --- 4. CONFIGURAÇÃO DO UPLOAD (v11.0) ---
const uploadDir = '/var/www/uploads/';
const mediaBaseUrl = 'https://media.hltech.org'; // (v16.0)

// (v11.0) Filtro de Segurança para Imagens
const fileFilter = (req, file, cb) => {
    if (file.mimetype === 'image/jpeg' || file.mimetype === 'image/png') {
        cb(null, true); // Aceita o arquivo
    } else {
        // Rejeita o arquivo
        cb(new Error('Tipo de arquivo não permitido.'), false); 
    }
};

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        const osId = req.params.id;
        const pastaDaOS = path.join(uploadDir, `os_${osId}`);
        fs.mkdirSync(pastaDaOS, { recursive: true });
        cb(null, pastaDaOS); 
    },
    filename: function (req, file, cb) {
        const ext = path.extname(file.originalname); 
        const novoNome = `${Date.now()}${ext}`;
        cb(null, novoNome);
    }
});

// (v11.0) Adiciona o 'fileFilter'
const upload = multer({ 
    storage: storage, 
    fileFilter: fileFilter 
});

// (v11.0) Middleware customizado para tratar o erro do fileFilter
const uploadComFiltro = (req, res, next) => {
    const u = upload.single('imagemOS');
    u(req, res, function (err) {
        if (err instanceof multer.MulterError) {
            return res.status(400).json({ error: err.message });
        } else if (err) {
            if (err.message.includes('Tipo de arquivo não permitido')) {
                 return res.status(400).json({ error: 'Tipo de arquivo não permitido. Envie apenas JPG ou PNG.' });
            }
            return res.status(500).json({ error: 'Erro desconhecido no upload.' });
        }
        next();
    });
};


// --- FUNÇÕES HELPER DE LOG (v13.0) ---
/**
 * Busca o ID do Técnico com base no email do usuário logado.
 */
async function getTecnicoIdFromEmail(email, db) {
    try {
        // Tenta encontrar um técnico com o email
        const [rows] = await db.query('SELECT id FROM Tecnicos WHERE email = ?', [email]);
        if (rows[0]) {
            return rows[0].id;
        }
        // Se não encontrar, retorna null (a ação será registrada como 'Sistema')
        return null;
    } catch (error) {
        console.error(`Erro ao buscar ID do técnico por email (${email}):`, error.message);
        return null; 
    }
}

/**
 * Registra uma ação no histórico da O.S.
 */
async function registrarLog(id_ordem_servico, userEmail, acao_text, connection = null) {
    const db = connection || pool; // Usa a conexão da transação ou o pool
    
    try {
        const tecnicoId = await getTecnicoIdFromEmail(userEmail, db);
        
        const sql = `
            INSERT INTO OS_Historico (id_ordem_servico, id_tecnico, acao) 
            VALUES (?, ?, ?)
        `;
        await db.query(sql, [id_ordem_servico, tecnicoId, acao_text]);
        
    } catch (error) {
        // Não quebra a aplicação principal se o log falhar
        console.error(`[FALHA NO LOG] OS #${id_ordem_servico}: ${acao_text}. Erro: ${error.message}`);
    }
}

// --- (v10.4) FUNÇÃO HELPER PARA ATUALIZAR VALOR TOTAL ---
async function atualizarValorTotalOS(osId, connection) {
    try {
        const [itens] = await connection.query(
            'SELECT SUM(valor_total) AS subtotal FROM OS_Itens WHERE id_ordem_servico = ?',
            [osId]
        );
        const subTotal = parseFloat(itens[0].subtotal || 0);
        const [os] = await connection.query(
            'SELECT valor_desconto FROM Ordens_de_Servico WHERE id = ?',
            [osId]
        );
        const desconto = parseFloat(os[0].valor_desconto || 0);
        const valorFinal = subTotal - desconto;
        await connection.query(
            'UPDATE Ordens_de_Servico SET valor_total = ? WHERE id = ?',
            [valorFinal, osId]
        );
    } catch (error) {
        console.error(`[hltech-api] (Transação) Erro ao atualizar valor total da O.S. #${osId}:`, error);
        throw error; 
    }
}


/* ======================================================
   ROTAS PÚBLICAS (NÃO PRECISAM DE TOKEN)
   ====================================================== */
app.post('/api/login', async (req, res) => {
    const { email, senha } = req.body;
    if (!email || !senha) {
        return res.status(400).json({ error: 'Email e senha são obrigatórios.' });
    }
    try {
        const [users] = await pool.query('SELECT * FROM Usuarios WHERE email = ?', [email]);
        if (users.length === 0) {
            return res.status(401).json({ error: 'Credenciais inválidas.' });
        }
        const user = users[0];
        const senhaValida = await bcrypt.compare(senha, user.senha_hash);
        if (!senhaValida) {
            return res.status(401).json({ error: 'Credenciais inválidas.' });
        }
        const token = jwt.sign(
            { id: user.id, email: user.email, nome: user.nome },
            JWT_SECRET,
            { expiresIn: '12h' }
        );
        res.json({
            message: `Bem-vindo, ${user.nome}!`,
            token: token
        });
    } catch (error) {
        console.error('Erro no login:', error);
        res.status(500).json({ error: 'Erro interno no servidor.' });
    }
});

/* ======================================================
   MIDDLEWARE DE VERIFICAÇÃO (O "Segurança")
   ====================================================== */
const checkToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) {
        return res.status(401).json({ error: 'Acesso negado. Nenhum token fornecido.' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
        next();
    } catch (error) {
        console.error('Token inválido:', error.message);
        return res.status(403).json({ error: 'Token inválido ou expirado.' });
    }
};

/* ======================================================
   ROTAS PROTEGIDAS (PRECISAM DE TOKEN)
   ====================================================== */
app.use('/api', checkToken);

// --- ROTA DE TESTE (PROTEGIDA) ---
app.get('/api', (req, res) => res.json({ message: `API da HL Tech no ar! (Logado como: ${req.user.email})` }));

// --- ROTAS DE CLIENTES ---
app.get('/api/clientes', async (req, res) => {
    try { 
        const [rows] = await pool.query('SELECT * FROM Clientes ORDER BY nome_completo'); 
        res.json(rows); 
    } catch (error) { 
        res.status(500).json({ error: 'Erro ao buscar clientes', details: error.message }); 
    }
});
app.post('/api/clientes', async (req, res) => {
    const { nome_completo, telefone, email, endereco } = req.body; 
    if (!nome_completo || !telefone) { 
        return res.status(400).json({ error: 'Nome e telefone são obrigatórios.' }); 
    } 
    try { 
        const [result] = await pool.query( 'INSERT INTO Clientes (nome_completo, telefone, email, endereco) VALUES (?, ?, ?, ?)', [nome_completo, telefone, email, endereco] ); 
        res.status(201).json({ id: result.insertId, message: 'Cliente cadastrado com sucesso!' }); 
    } catch (error) { 
        res.status(500).json({ error: 'Erro ao cadastrar cliente', details: error.message }); 
    }
});
app.delete('/api/clientes/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const [osRows] = await pool.query('SELECT id FROM Ordens_de_Servico WHERE id_cliente = ? LIMIT 1', [id]);
        if (osRows.length > 0) {
            return res.status(400).json({ error: 'Este cliente não pode ser excluído pois possui Ordens de Serviço associadas.' });
        }
        await pool.query('DELETE FROM Dispositivos WHERE id_cliente = ?', [id]);
        await pool.query('DELETE FROM Clientes WHERE id = ?', [id]);
        res.json({ message: 'Cliente (e seus dispositivos) foram excluídos com sucesso.' });
    } catch (error) {
        res.status(500).json({ error: 'Erro de servidor ao excluir cliente.', details: error.message });
    }
});

// --- ROTAS DE DISPOSITIVOS ---
app.post('/api/dispositivos', async (req, res) => {
    // (v10.4) Corrigido para salvar marca_modelo
    const { id_cliente, tipo, marca_modelo, numero_serie, defeito_relatado } = req.body; 
    if (!id_cliente || !tipo || !defeito_relatado) { 
        return res.status(400).json({ error: 'ID do Cliente, Tipo e Defeito são obrigatórios.' }); 
    } 
    try { 
        const [result] = await pool.query( 'INSERT INTO Dispositivos (id_cliente, tipo, marca_modelo, numero_serie, defeito_relatado) VALUES (?, ?, ?, ?, ?)', [id_cliente, tipo, marca_modelo, numero_serie, defeito_relatado] ); 
        res.status(201).json({ id: result.insertId, message: 'Dispositivo cadastrado com sucesso!' }); 
    } catch (error) { 
        res.status(500).json({ error: 'Erro ao cadastrar dispositivo', details: error.message }); 
    }
});
app.get('/api/dispositivos', async (req, res) => {
    const { cliente_id } = req.query; 
    try { 
        if (cliente_id) {
            const [rows] = await pool.query('SELECT * FROM Dispositivos WHERE id_cliente = ?', [cliente_id]); 
            res.json(rows);
        } else {
            const [rows] = await pool.query(
                `SELECT d.*, c.nome_completo AS cliente_nome 
                 FROM Dispositivos AS d
                 JOIN Clientes AS c ON d.id_cliente = c.id
                 ORDER BY d.id DESC`
            );
            res.json(rows);
        }
    } catch (error) { 
        res.status(500).json({ error: 'Erro ao buscar dispositivos', details: error.message }); 
    }
});
app.delete('/api/dispositivos/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const [osRows] = await pool.query('SELECT id FROM Ordens_de_Servico WHERE id_dispositivo = ? LIMIT 1', [id]);
        if (osRows.length > 0) {
            return res.status(400).json({ error: 'Este dispositivo não pode ser excluído pois está associado a uma ou mais Ordens de Serviço.' });
        }
        await pool.query('DELETE FROM Dispositivos WHERE id = ?', [id]);
        res.json({ message: 'Dispositivo excluído com sucesso.' });
    } catch (error) {
        console.error('Erro ao excluir dispositivo:', error);
        res.status(500).json({ error: 'Erro de servidor ao excluir dispositivo.', details: error.message });
    }
});

// --- ROTAS DE TÉCNICOS (Fase 2) ---

// Listar Técnicos
app.get('/api/tecnicos', async (req, res) => {
    try { 
        const [rows] = await pool.query('SELECT id, nome_completo, email FROM Tecnicos WHERE ativo = true ORDER BY nome_completo'); 
        res.json(rows); 
    } catch (error) { 
        res.status(500).json({ error: 'Erro ao buscar técnicos', details: error.message }); 
    }
});

// Cadastrar Técnico
app.post('/api/tecnicos', async (req, res) => {
    const { nome_completo, email } = req.body;
    if (!nome_completo) {
        return res.status(400).json({ error: 'Nome do técnico é obrigatório.' });
    }
    try {
        // Verifica se já existe
        const [existente] = await pool.query('SELECT id FROM Tecnicos WHERE email = ?', [email]);
        if (email && existente.length > 0) {
             // Se existir, apenas reativa
             await pool.query('UPDATE Tecnicos SET ativo = true, nome_completo = ? WHERE id = ?', [nome_completo, existente[0].id]);
             return res.json({ message: 'Técnico reativado/atualizado com sucesso!' });
        }

        await pool.query('INSERT INTO Tecnicos (nome_completo, email, ativo) VALUES (?, ?, true)', [nome_completo, email]);
        res.status(201).json({ message: 'Técnico cadastrado com sucesso!' });
    } catch (error) {
        res.status(500).json({ error: 'Erro ao cadastrar técnico.', details: error.message });
    }
});

// Excluir Técnico (Soft Delete)
app.delete('/api/tecnicos/:id', async (req, res) => {
    const { id } = req.params;
    try {
        await pool.query('UPDATE Tecnicos SET ativo = false WHERE id = ?', [id]);
        res.json({ message: 'Técnico removido da lista (desativado) com sucesso.' });
    } catch (error) {
        res.status(500).json({ error: 'Erro ao remover técnico.', details: error.message });
    }
});


// --- ROTAS DE O.S. (PROTEGIDAS) ---

// (v17.0) Rota GET /api/ordens com Filtros e Telefone
app.get('/api/ordens', async (req, res) => {
    try {
        const { status, cliente_id, tecnico_id, data_inicio, data_fim } = req.query;
        let sql = `
            SELECT 
                os.*, 
                c.nome_completo,
                c.telefone AS cliente_telefone, /* (NOVO v17.0) Busca o telefone do cliente */
                t.nome_completo AS tecnico_nome 
            FROM Ordens_de_Servico AS os 
            JOIN Clientes AS c ON os.id_cliente = c.id
            LEFT JOIN Tecnicos AS t ON os.id_tecnico = t.id
        `;
        const whereClauses = [];
        const values = [];

        if (status) {
            whereClauses.push("os.status = ?");
            values.push(status);
        }
        if (cliente_id) {
            whereClauses.push("os.id_cliente = ?");
            values.push(cliente_id);
        }
        if (tecnico_id) {
            whereClauses.push("os.id_tecnico = ?");
            values.push(tecnico_id);
        }
        if (data_inicio) {
            whereClauses.push("DATE(os.data_entrada) >= ?");
            values.push(data_inicio);
        }
        if (data_fim) {
            whereClauses.push("DATE(os.data_entrada) <= ?");
            values.push(data_fim);
        }

        if (whereClauses.length > 0) {
            sql += " WHERE " + whereClauses.join(" AND ");
        }
        sql += " ORDER BY os.data_entrada DESC"; 

        const [rows] = await pool.query(sql, values); 
        res.json(rows); 
        
    } catch (error) { 
        console.error('Erro ao buscar Ordens de Serviço com filtros:', error);
        res.status(500).json({ error: 'Erro ao buscar Ordens de Serviço', details: error.message }); 
    }
});

// (v13.0)
app.post('/api/ordens', async (req, res) => {
    const { 
        id_cliente, id_dispositivo, status,
        laudo_tecnico, acessorios, id_tecnico,
        valor_desconto, termo_garantia 
    } = req.body; 
    if (!id_cliente || !id_dispositivo) { 
        return res.status(400).json({ error: 'ID do Cliente e ID do Dispositivo são obrigatórios.' }); 
    } 
    try { 
        const sql = `
            INSERT INTO Ordens_de_Servico 
            (id_cliente, id_dispositivo, status, laudo_tecnico, acessorios, 
             id_tecnico, valor_desconto, termo_garantia, valor_total) 
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0.00)
        `;
        const [result] = await pool.query(sql, [
            id_cliente, id_dispositivo, status || 'Orçamento',
            laudo_tecnico, acessorios, id_tecnico || null,
            valor_desconto || 0.00, termo_garantia
        ]); 
        const novoOsId = result.insertId;
        const acao = `O.S. Criada com status: '${status || 'Orçamento'}'`;
        await registrarLog(novoOsId, req.user.email, acao);
        res.status(201).json({ id: novoOsId, message: 'Ordem de Serviço criada com sucesso!' }); 
    } catch (error) { 
        console.error('Erro em POST /api/ordens:', error); 
        res.status(500).json({ error: 'Erro ao criar Ordem de Serviço', details: error.message }); 
    }
});
app.delete('/api/ordens/:id', async (req, res) => {
    const { id } = req.params;
    try {
        await pool.query('DELETE FROM Ordens_de_Servico WHERE id = ?', [id]);
        res.json({ message: 'O.S. e todos os seus itens/imagens associados foram excluídos com sucesso.' });
    } catch (error) {
        res.status(500).json({ error: 'Erro de servidor ao excluir O.S.', details: error.message });
    }
});


// (v13.0)
app.put('/api/ordens/:id/status', async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    if (!status) {
        return res.status(400).json({ error: 'O campo "status" é obrigatório.' });
    }
    let sqlQuery;
    const params = [status, id];
    if (status === 'Concluído' || status === 'Cancelado') {
        sqlQuery = `
            UPDATE Ordens_de_Servico 
            SET status = ?, dt_saida = CURDATE(), hr_saida = CURTIME() 
            WHERE id = ?
        `;
    } else {
        sqlQuery = `
            UPDATE Ordens_de_Servico 
            SET status = ?, dt_saida = NULL, hr_saida = NULL 
            WHERE id = ?
        `;
    }
    try {
        await pool.query(sqlQuery, params); 
        const acao = `Status alterado para: '${status}'`;
        await registrarLog(id, req.user.email, acao);
        res.json({ message: 'Status atualizado com sucesso!' });
    } catch (error) {
        console.error('Erro ao atualizar status da O.S.:', error);
        res.status(500).json({ error: 'Erro de servidor ao atualizar status.', details: error.message });
    }
});


// (v13.0)
app.put('/api/ordens/:id/detalhes', async (req, res) => {
    const { id: osId } = req.params;
    const { 
        laudo_tecnico, 
        acessorios, 
        id_tecnico, 
        termo_garantia, 
        valor_desconto 
    } = req.body;
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const sql = `
            UPDATE Ordens_de_Servico 
            SET 
                laudo_tecnico = ?, 
                acessorios = ?, 
                id_tecnico = ?, 
                termo_garantia = ?, 
                valor_desconto = ?
            WHERE id = ?
        `;
        await connection.query(sql, [
            laudo_tecnico, 
            acessorios, 
            id_tecnico || null,
            termo_garantia, 
            valor_desconto || 0.00,
            osId
        ]);
        await atualizarValorTotalOS(osId, connection);
        const acao = `Detalhes da O.S. (Laudo/Acessórios/Técnico/Desconto) atualizados.`;
        await registrarLog(osId, req.user.email, acao, connection);
        await connection.commit();
        res.json({ message: 'Detalhes da O.S. atualizados com sucesso!' });
    } catch (error) {
        if (connection) {
            await connection.rollback();
        }
        console.error(`Erro ao atualizar detalhes da O.S. #${osId}:`, error);
        res.status(500).json({ error: 'Erro de servidor ao salvar detalhes.', details: error.message });
    } finally {
        if (connection) {
            connection.release();
        }
    }
});


// --- ROTAS DE UPLOAD E ITENS (PROTEGIDAS) ---

// (v13.0)
app.post('/api/ordens/:id/upload', uploadComFiltro, async (req, res) => {
    const osId = req.params.id; 
    if (!req.file) { 
        return res.status(400).json({ error: 'Nenhum arquivo enviado.' }); 
    } 
    const urlPublica = `${mediaBaseUrl}/os_${osId}/${req.file.filename}`; 
    try { 
        await pool.query( 'INSERT INTO Imagens_OS (id_ordem_servico, url_publica, descricao) VALUES (?, ?, ?)', [osId, urlPublica, req.file.originalname] ); 
        const acao = `Imagem adicionada: ${req.file.originalname}`;
        await registrarLog(osId, req.user.email, acao);
        res.json({ message: 'Upload com sucesso!', imageUrl: urlPublica }); 
    } catch (error) { 
        res.status(500).json({ error: 'Arquivo salvo, mas falha ao atualizar BD.', details: error.message }); 
    }
});


app.get('/api/ordens/:id/imagens', async (req, res) => {
    const osId = req.params.id; 
    try { 
        const [rows] = await pool.query('SELECT * FROM Imagens_OS WHERE id_ordem_servico = ?', [osId]); 
        res.json(rows); 
    } catch (error) { 
        res.status(500).json({ error: 'Erro ao buscar imagens da O.S.', details: error.message }); 
    }
});

// (v13.0)
app.get('/api/ordens/:id/historico', async (req, res) => {
    const { id } = req.params;
    try {
        const sql = `
            SELECT h.acao, h.data_acao, t.nome_completo AS tecnico_nome
            FROM OS_Historico AS h
            LEFT JOIN Tecnicos AS t ON h.id_tecnico = t.id
            WHERE h.id_ordem_servico = ?
            ORDER BY h.data_acao DESC
        `;
        const [rows] = await pool.query(sql, [id]);
        res.json(rows);
    } catch (error) {
        console.error('Erro ao buscar histórico da O.S.:', error);
        res.status(500).json({ error: 'Erro ao buscar histórico da O.S.', details: error.message }); 
    }
});


app.get('/api/ordens/:id/itens', async (req, res) => {
    const osId = req.params.id;
    try {
        const [rows] = await pool.query('SELECT * FROM OS_Itens WHERE id_ordem_servico = ? ORDER BY tipo, descricao', [osId]);
        res.json(rows);
    } catch (error) {
        res.status(500).json({ error: 'Erro ao buscar itens da O.S.', details: error.message }); 
    }
});

// (v13.0)
app.post('/api/ordens/:id/itens', async (req, res) => {
    const osId = req.params.id;
    const { tipo, descricao, garantia, quantidade, valor_unitario } = req.body;
    if (!tipo || !descricao || !quantidade || !valor_unitario) {
        return res.status(400).json({ error: 'Tipo, Descrição, Qnt e Valor Unit. são obrigatórios.' });
    }
    const valorTotalItem = parseFloat(quantidade) * parseFloat(valor_unitario);
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const sql = `INSERT INTO OS_Itens (id_ordem_servico, tipo, descricao, garantia, quantidade, valor_unitario, valor_total) VALUES (?, ?, ?, ?, ?, ?, ?)`;
        await connection.query(sql, [osId, tipo, descricao, garantia, quantidade, valor_unitario, valorTotalItem]);
        await atualizarValorTotalOS(osId, connection);
        const acao = `Item adicionado: ${descricao} (Qtd: ${quantidade}, V.U.: R$ ${valor_unitario})`;
        await registrarLog(osId, req.user.email, acao, connection);
        await connection.commit();
        res.status(201).json({ message: 'Item adicionado e valor total atualizado!' });
    } catch (error) {
        if (connection) {
            await connection.rollback();
        }
        console.error(`[hltech-api] Erro na transação de adicionar item (O.S. #${osId}):`, error);
        res.status(500).json({ error: 'Erro ao salvar item no BD.', details: error.message });
    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// (v13.0)
app.delete('/api/ordens/itens/:item_id', async (req, res) => {
    const itemId = req.params.item_id;
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const [itemRows] = await connection.query('SELECT id_ordem_servico, descricao FROM OS_Itens WHERE id = ?', [itemId]);
        if (itemRows.length === 0) {
            throw new Error('Item não encontrado.');
        }
        const osId = itemRows[0].id_ordem_servico;
        const descricaoItem = itemRows[0].descricao || `Item ID #${itemId}`;
        await connection.query('DELETE FROM OS_Itens WHERE id = ?', [itemId]);
        await atualizarValorTotalOS(osId, connection);
        const acao = `Item removido: ${descricaoItem}`;
        await registrarLog(osId, req.user.email, acao, connection);
        await connection.commit();
        res.json({ message: 'Item excluído e valor total atualizado!' });
    } catch (error) {
        if (connection) {
            await connection.rollback();
        }
        console.error(`[hltech-api] Erro na transação de excluir item (ID #${itemId}):`, error);
        res.status(500).json({ error: 'Erro ao excluir item do BD.', details: error.message });
    } finally {
        if (connection) {
            connection.release();
        }
    }
});


// (v16.0) ROTA PARA SALVAR ASSINATURA
app.post('/api/ordens/:id/salvar-assinatura', async (req, res) => {
    const { id: osId } = req.params;
    const { assinaturaBase64 } = req.body; 

    if (!assinaturaBase64) {
        return res.status(400).json({ error: 'Nenhuma assinatura enviada.' });
    }

    try {
        const base64Data = assinaturaBase64.replace(/^data:image\/png;base64,/, "");
        const imageBuffer = Buffer.from(base64Data, 'base64');
        
        const pastaDaOS = path.join(uploadDir, `os_${osId}`);
        fs.mkdirSync(pastaDaOS, { recursive: true }); 
        
        const nomeArquivo = 'assinatura_cliente.png';
        const filePath = path.join(pastaDaOS, nomeArquivo);
        
        fs.writeFileSync(filePath, imageBuffer);
        
        const urlPublica = `${mediaBaseUrl}/os_${osId}/${nomeArquivo}`;
        
        await pool.query(
            'UPDATE Ordens_de_Servico SET assinatura_cliente_url = ? WHERE id = ?',
            [urlPublica, osId]
        );
        
        await registrarLog(osId, req.user.email, "Assinatura do cliente salva.");

        res.json({ message: 'Assinatura salva com sucesso!', imageUrl: urlPublica });

    } catch (error) {
        console.error(`Erro ao salvar assinatura da O.S. #${osId}:`, error);
        res.status(500).json({ error: 'Erro de servidor ao salvar assinatura.', details: error.message });
    }
});


// --- ROTA DO PDF (PROTEGIDA) ---
function getLogoBase64() {
    const logoPath = path.join(__dirname, 'logo_hltech.png');
    try {
        const logoBytes = fs.readFileSync(logoPath);
        return `data:image/png;base64,${logoBytes.toString('base64')}`;
    } catch (e) {
        console.warn("AVISO: Arquivo 'logo_hltech.png' não encontrado. O PDF será gerado sem logo.");
        return '';
    }
}
function formatarDataHora(dataISO, tipo) {
    if (!dataISO) return '';
    try {
        if (tipo === 'hora' && dataISO.length >= 5) {
            return dataISO.substring(0, 5); 
        }
        const data = new Date(dataISO);
        const options = { timeZone: 'America/Sao_Paulo' };
        if (tipo === 'data') {
            options.day = '2-digit';
            options.month = '2-digit';
            options.year = 'numeric';
            return data.toLocaleDateString('pt-BR', options);
        }
        if (tipo === 'hora') {
            options.hour = '2-digit';
            options.minute = '2-digit';
            return data.toLocaleTimeString('pt-BR', options);
        }
        return data.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    } catch (e) {
        console.warn(`Erro ao formatar data: ${dataISO}`, e);
        return '';
    }
}

// (v16.2) ROTA DO PDF CORRIGIDA
app.get('/api/ordens/:id/gerar-documento', async (req, res) => {
    const { id: osId } = req.params;
    try {
        console.log(`[hltech-api] Iniciando geração de PDF para O.S. #${osId}...`);
        const [ordens] = await pool.query(
            `SELECT 
                os.*, 
                c.nome_completo AS cliente_nome, c.telefone AS cliente_telefone, c.endereco AS cliente_endereco,
                d.tipo AS dispositivo_tipo, d.marca_modelo AS dispositivo_modelo, d.defeito_relatado AS dispositivo_defeito, d.numero_serie AS dispositivo_serie,
                t.nome_completo AS tecnico_nome,
                os.assinatura_cliente_url
             FROM Ordens_de_Servico AS os
             JOIN Clientes AS c ON os.id_cliente = c.id
             JOIN Dispositivos AS d ON os.id_dispositivo = d.id
             LEFT JOIN Tecnicos AS t ON os.id_tecnico = t.id
             WHERE os.id = ?`,
            [osId]
        );
        const [itens] = await pool.query('SELECT * FROM OS_Itens WHERE id_ordem_servico = ? ORDER BY tipo', [osId]);
        if (ordens.length === 0) {
            return res.status(404).json({ error: 'Ordem de Serviço não encontrada.' });
        }
        const os = ordens[0];
        const produtos = itens.filter(item => item.tipo === 'PRODUTO');
        const servicos = itens.filter(item => item.tipo === 'SERVICO');
        const logoBase64 = getLogoBase64(); 
        const totalProdutos = produtos.reduce((acc, item) => acc + parseFloat(item.valor_total), 0);
        const totalServicos = servicos.reduce((acc, item) => acc + parseFloat(item.valor_total), 0);
        const desconto = parseFloat(os.valor_desconto || 0);
        const valorFinal = parseFloat(os.valor_total); // (v10.4) Corrigido

        // (v16.2) Lógica da assinatura corrigida
        const assinaturaHtml = os.assinatura_cliente_url 
            ? `<img src="${os.assinatura_cliente_url}" 
                   style="height: 40px; width: auto; display: block; margin: 0 auto; margin-bottom: -40px; position: relative; z-index: 1;" 
                   alt="Assinatura">
               <p>Assinatura do cliente</p>`
            : `<p>Assinatura do cliente</p>`;
        
        const htmlParaPDF = `
            <html>
            <head>
                <style>
                    @import url('https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&family=Poppins:wght@600;700&display=swap');
                    body { font-family: 'Roboto', sans-serif; font-size: 9pt; line-height: 1.4; color: #333; margin: 0; }
                    .pagina { width: 210mm; height: 297mm; padding: 15mm; box-sizing: border-box; display: flex; flex-direction: column; }
                    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #333; padding-bottom: 10px; }
                    .header-logo img { height: 80px; }
                    .header-empresa { text-align: right; font-size: 10pt; }
                    .header-empresa h1 { font-family: 'Poppins', sans-serif; font-size: 16pt; color: #000; margin: 0 0 5px 0; }
                    .header-empresa p { margin: 0; }
                    .titulo-os { text-align: center; margin: 15px 0; }
                    .titulo-os h2 { font-family: 'Poppins', sans-serif; font-size: 16pt; margin: 0; display: inline-block; border-bottom: 1px solid #999; padding-bottom: 5px; }
                    .titulo-os p { font-size: 11pt; font-weight: bold; margin-top: 5px; }
                    .info-tabela { width: 100%; border-collapse: collapse; border: 1px solid #000; margin-bottom: 15px; font-size: 8.5pt; }
                    .info-tabela th, .info-tabela td { border: 1px solid #000; padding: 4px 6px; vertical-align: top; }
                    .info-tabela th { background-color: #EAEAEA; font-weight: bold; text-align: left; width: 15%; }
                    .info-tabela td { width: 35%; }
                    .itens-tabela { width: 100%; border-collapse: collapse; border: 1px solid #000; margin-bottom: 15px; font-size: 8.5pt; }
                    .itens-tabela thead th { background-color: #EAEAEA; border: 1px solid #000; padding: 5px 6px; text-align: left; }
                    .itens-tabela tbody td { border: 1px solid #000; padding: 4px 6px; }
                    .itens-tabela .col-garantia { width: 15%; }
                    .itens-tabela .col-quant { width: 8%; text-align: center; }
                    .itens-tabela .col-valor { width: 15%; text-align: right; }
                    .totais-container { margin-top: auto; }
                    .totais-tabela { width: 100%; border-collapse: collapse; font-size: 10pt; }
                    .totais-tabela td { padding: 8px 10px; border: 1px solid #000; }
                    .totais-tabela .label { background-color: #EAEAEA; font-weight: bold; text-align: right; width: 20%; }
                    .totais-tabela .valor { font-weight: bold; font-size: 11pt; text-align: right; width: 30%; }
                    .assinaturas { display: flex; justify-content: space-around; margin-top: 40px; }
                    .assinatura-bloco { text-align: center; font-size: 9pt; width: 40%; }
                    /* Este <p> pega a linha e a margem */
                    .assinatura-bloco p { border-top: 1px solid #333; padding-top: 8px; margin-top: 40px; }
                </style>
            </head>
            <body>
                <div class="pagina">
                    <header class="header">
                        <div class="header-logo">
                            ${logoBase64 ? `<img src="${logoBase64}" alt="HL Tech Logo">` : '<h1>HL TECH</h1>'}
                        </div>
                        <div class="header-empresa">
                            <h1>HL TECH</h1>
                            <p>Maceió-AL</p>
                            <p>Telefone: (82) 99916-1999</p>
                        </div>
                    </header>
                    <div class="titulo-os">
                        <h2>ORDEM DE SERVIÇO</h2>
                        <p>${os.status || 'Aberto'}</p>
                    </div>
                    <table class="info-tabela">
                        <tr>
                            <th>Nº OS</th> <td>${os.id}</td>
                            <th>Dt. Entrada</th> <td>${formatarDataHora(os.data_entrada, 'data')}</td>
                            <th>Hr. Entrada</th> <td>${formatarDataHora(os.data_entrada, 'hora')}</td>
                        </tr>
                        <tr>
                            <th>Dt. Saída</th> <td>${formatarDataHora(os.dt_saida, 'data')}</td>
                            <th>Hr. Saída</th> <td>${formatarDataHora(os.hr_saida, 'hora')}</td>
                            <th>Técnico</th> <td>${os.tecnico_nome || ''}</td>
                        </tr>
                    </table>
                    <table class="info-tabela">
                        <tr>
                            <th style="width: 10%">Cliente</th> <td colspan="3">${os.cliente_nome || ''}</td>
                            <th style="width: 10%">Telefone/Celular</th> <td style="width: 25%">${os.cliente_telefone || ''}</td>
                        </tr>
                        <tr> <th>Endereço</th> <td colspan="5">${os.cliente_endereco || ''}</td> </tr>
                    </table>
                    <table class="info-tabela">
                        <tr>
                            <th style="width: 10%">Equipamento</th> <td style="width: 40%">${os.dispositivo_tipo || ''}</td>
                            <th>Marca / Modelo</th> <td>${os.dispositivo_modelo || ''}</td>
                            <th>Nº Série</th> <td>${os.dispositivo_serie || ''}</td>
                        </tr>
                        <tr> <th>Defeito Relatado</th> <td colspan="5">${os.dispositivo_defeito || ''}</td> </tr>
                        <tr> <th>Laudo Técnico</th> <td colspan="5">${os.laudo_tecnico || ''}</td> </tr>
                    </table>
                    <table class="itens-tabela">
                        <thead>
                            <tr> <th>Produto(s)</th> <th class="col-garantia">Garantia</th> <th class="col-quant">Quant</th> <th class="col-valor">Valor Unit</th> <th class="col-valor">Total</th> </tr>
                        </thead>
                        <tbody>
                            ${produtos.length === 0 ? '<tr><td colspan="5">Nenhum produto adicionado.</td></tr>' : 
                              produtos.map(p => `
                                <tr>
                                    <td>${p.descricao}</td> <td>${p.garantia || ''}</td> <td style="text-align: center;">${p.quantidade}</td>
                                    <td style="text-align: right;">R$ ${parseFloat(p.valor_unitario).toFixed(2)}</td> <td style="text-align: right;">R$ ${parseFloat(p.valor_total).toFixed(2)}</td>
                                </tr>`).join('')
                            }
                        </tbody>
                    </table>
                    <table class="itens-tabela">
                        <thead>
                            <tr> <th>Serviço(s)</th> <th class="col-garantia">Garantia</th> <th class="col-quant">Quant</th> <th class="col-valor">Valor Unit</th> <th class="col-valor">Total</th> </tr>
                        </thead>
                        <tbody>
                             ${servicos.length === 0 ? '<tr><td colspan="5">Nenhum serviço adicionado.</td></tr>' : 
                              servicos.map(s => `
                                <tr>
                                    <td>${s.descricao}</td> <td>${s.garantia || ''}</td> <td style="text-align: center;">${s.quantidade}</td>
                                    <td style="text-align: right;">R$ ${parseFloat(s.valor_unitario).toFixed(2)}</td> <td style="text-align: right;">R$ ${parseFloat(s.valor_total).toFixed(2)}</td>
                                </tr>`).join('')
                            }
                        </tbody>
                    </table>
                    <table class="info-tabela">
                        <tr> <th style="width: 10%">Observação</th> <td>${os.servicos_executados || ''}</td> </tr>
                        <tr> <th>Acessórios</th> <td>${os.acessorios || ''}</td> </tr>
                        <tr> <th>Termo de Garantia</th> <td>${os.termo_garantia || ''}</td> </tr>
                    </table>
                    <div class="totais-container">
                        <table class="totais-tabela">
                             <tr>
                                <td class="label">Valor das Peças</td> <td class="label">Valor do Serviço</td> <td class="label">Desconto</td> <td class="label" style="background-color: #333; color: white;">Valor Total</td>
                            </tr>
                            <tr>
                                <td class="valor">R$ ${totalProdutos.toFixed(2)}</td> <td class="valor">R$ ${totalServicos.toFixed(2)}</td> <td class="valor">R$ ${desconto.toFixed(2)}</td> <td class="valor" style="font-size: 14pt;">R$ ${valorFinal.toFixed(2)}</td>
                            </tr>
                        </table>
                        
                        <div class="assinaturas">
                            <div class="assinatura-bloco">
                                <p>Assinatura da loja</p>
                            </div>
                            <div class="assinatura-bloco">
                                ${assinaturaHtml} </div>
                        </div>
                    </div>
                </div>
            </body>
            </html>
        `;
        
        const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--single-process'] });
        const page = await browser.newPage();
        await page.setContent(htmlParaPDF, { waitUntil: 'networkidle0' });
        const pdfBytes = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: { top: '0px', right: '0px', bottom: '0px', left: '0px' }
        });
        await browser.close();
        console.log(`[hltech-api] PDF para O.S. #${osId} gerado com sucesso.`);

        res.setHeader('Content-Length', pdfBytes.length);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename=OS-${os.id}.pdf`); 
        res.send(pdfBytes);

    } catch (error) {
        console.error(`Erro ao gerar PDF para O.S. #${osId}:`, error);
        res.status(500).json({ error: 'Erro ao gerar documento', details: error.message });
    }
});


// --- ROTAS FINANCEIRAS (Módulo Novo - Fase 4) ---

// 1. Listar Despesas
app.get('/api/financeiro/despesas', async (req, res) => {
    const { mes, ano } = req.query;
    try {
        let sql = 'SELECT * FROM Despesas';
        const params = [];
        if (mes && ano) {
            sql += ' WHERE MONTH(data_despesa) = ? AND YEAR(data_despesa) = ?';
            params.push(mes, ano);
        }
        sql += ' ORDER BY data_despesa DESC';
        const [rows] = await pool.query(sql, params);
        res.json(rows);
    } catch (error) {
        res.status(500).json({ error: 'Erro ao buscar despesas.', details: error.message });
    }
});

// 2. Adicionar Despesa
app.post('/api/financeiro/despesas', async (req, res) => {
    const { descricao, categoria, valor, data_despesa } = req.body;
    if (!descricao || !valor || !data_despesa) {
        return res.status(400).json({ error: 'Dados obrigatórios faltando (Descrição, Valor, Data).' });
    }
    try {
        await pool.query(
            'INSERT INTO Despesas (descricao, categoria, valor, data_despesa) VALUES (?, ?, ?, ?)',
            [descricao, categoria || 'Geral', valor, data_despesa]
        );
        res.status(201).json({ message: 'Despesa registrada com sucesso!' });
    } catch (error) {
        res.status(500).json({ error: 'Erro ao salvar despesa.', details: error.message });
    }
});

// 3. Excluir Despesa
app.delete('/api/financeiro/despesas/:id', async (req, res) => {
    const { id } = req.params;
    try {
        await pool.query('DELETE FROM Despesas WHERE id = ?', [id]);
        res.json({ message: 'Despesa excluída.' });
    } catch (error) {
        res.status(500).json({ error: 'Erro ao excluir despesa.', details: error.message });
    }
});

// 4. Resumo Financeiro (Entradas vs Saídas)
app.get('/api/financeiro/resumo', async (req, res) => {
    const { mes, ano } = req.query;
    const dataAtual = new Date();
    const mesBusca = mes || (dataAtual.getMonth() + 1);
    const anoBusca = ano || dataAtual.getFullYear();

    try {
        // Entradas (OS Concluídas)
        const [entradas] = await pool.query(`
            SELECT SUM(valor_total) AS total_entradas 
            FROM Ordens_de_Servico 
            WHERE status = 'Concluído' 
            AND MONTH(dt_saida) = ? AND YEAR(dt_saida) = ?`, 
            [mesBusca, anoBusca]
        );

        // Saídas (Despesas)
        const [saidas] = await pool.query(`
            SELECT SUM(valor) AS total_saidas 
            FROM Despesas 
            WHERE MONTH(data_despesa) = ? AND YEAR(data_despesa) = ?`, 
            [mesBusca, anoBusca]
        );

        const totalEntradas = parseFloat(entradas[0].total_entradas || 0);
        const totalSaidas = parseFloat(saidas[0].total_saidas || 0);
        const lucroLiquido = totalEntradas - totalSaidas;

        res.json({
            mes: mesBusca,
            ano: anoBusca,
            entradas: totalEntradas,
            saidas: totalSaidas,
            lucro: lucroLiquido
        });
    } catch (error) {
        console.error('Erro no resumo financeiro:', error);
        res.status(500).json({ error: 'Erro ao calcular resumo.', details: error.message });
    }
});


// --- ROTA DO DASHBOARD (v17.3 ATUALIZADA) ---
app.get('/api/dashboard/estatisticas', async (req, res) => {
    try {
        // 1. O.S. por Status
        const queryStatus = `
            SELECT status, COUNT(*) as contagem 
            FROM Ordens_de_Servico 
            GROUP BY status;
        `;
        // 2. Faturamento (7 dias)
        const queryFaturamento = `
            SELECT 
                DATE(dt_saida) as data, 
                SUM(valor_total) as faturamento 
            FROM Ordens_de_Servico 
            WHERE 
                status = 'Concluído' AND 
                dt_saida >= CURDATE() - INTERVAL 7 DAY 
            GROUP BY DATE(dt_saida) 
            ORDER BY data ASC;
        `;
        // 3. Performance Técnicos
        const queryTecnicos = `
            SELECT 
                t.nome_completo, 
                COUNT(os.id) as contagem 
            FROM Ordens_de_Servico AS os
            JOIN Tecnicos AS t ON os.id_tecnico = t.id
            WHERE os.status = 'Concluído'
            GROUP BY t.nome_completo
            ORDER BY contagem DESC
            LIMIT 5;
        `;
        // 4. (NOVO) Top Dispositivos (Por Tipo)
        const queryDispositivos = `
            SELECT tipo, COUNT(*) as contagem 
            FROM Dispositivos 
            GROUP BY tipo 
            ORDER BY contagem DESC 
            LIMIT 5;
        `;

        const [
            [statusResult], 
            [faturamentoResult], 
            [tecnicosResult],
            [dispositivosResult] // Novo resultado
        ] = await Promise.all([
            pool.query(queryStatus),
            pool.query(queryFaturamento),
            pool.query(queryTecnicos),
            pool.query(queryDispositivos)
        ]);

        res.json({
            osPorStatus: statusResult,
            faturamento7Dias: faturamentoResult,
            tecnicoPerformance: tecnicosResult,
            topDispositivos: dispositivosResult // Envia para o frontend
        });
    } catch (error) {
        console.error('Erro ao buscar estatísticas do dashboard:', error);
        res.status(500).json({ error: 'Erro ao buscar estatísticas.', details: error.message });
    }
});

// --- ROTA DE BUSCA GLOBAL (NOVO v17.1) ---
app.get('/api/busca-global', async (req, res) => {
    const { termo } = req.query;
    
    if (!termo || termo.length < 3) {
        return res.status(400).json({ error: 'Digite pelo menos 3 caracteres.' });
    }

    const termoLike = `%${termo}%`;

    try {
        // Executa as 3 buscas em paralelo para ser rápido
        const [clientes] = await pool.query(
            `SELECT id, nome_completo, telefone FROM Clientes 
             WHERE nome_completo LIKE ? OR telefone LIKE ? OR email LIKE ? LIMIT 5`,
            [termoLike, termoLike, termoLike]
        );

        const [ordens] = await pool.query(
            `SELECT os.id, c.nome_completo, os.status, d.marca_modelo 
             FROM Ordens_de_Servico AS os
             JOIN Clientes AS c ON os.id_cliente = c.id
             JOIN Dispositivos AS d ON os.id_dispositivo = d.id
             WHERE c.nome_completo LIKE ? OR os.id = ? OR d.marca_modelo LIKE ? LIMIT 5`,
            [termoLike, termo, termoLike] // O ID busca exato, o resto é LIKE
        );

        const [dispositivos] = await pool.query(
            `SELECT d.id, d.tipo, d.marca_modelo, c.nome_completo 
             FROM Dispositivos AS d
             JOIN Clientes AS c ON d.id_cliente = c.id
             WHERE d.marca_modelo LIKE ? OR d.numero_serie LIKE ? LIMIT 5`,
            [termoLike, termoLike]
        );

        res.json({ clientes, ordens, dispositivos });

    } catch (error) {
        console.error('Erro na busca global:', error);
        res.status(500).json({ error: 'Erro ao realizar busca.', details: error.message });
    }
});

// --- Iniciar o Servidor ---
const serverPort = process.env.PORT || 4000;
app.listen(serverPort, () => {
    console.log(`[hltech-api] API v17.3 (Dashboard Completo) rodando em http://localhost:${serverPort}`);
});