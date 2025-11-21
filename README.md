# HL Tech SaaS - API (Backend)

Este repositório contém a API RESTful do sistema de gestão HL Tech SaaS. Desenvolvida em Node.js com Express, ela gerencia autenticação, banco de dados MySQL, uploads de arquivos, geração de PDFs e lógica financeira.

## 🚀 Tecnologias Utilizadas

- **Runtime:** Node.js
- **Framework:** Express.js
- **Banco de Dados:** MySQL (via `mysql2`)
- **Autenticação:** JWT (JSON Web Token) & Bcryptjs
- **Arquivos/Upload:** Multer (com filtro de segurança para imagens)
- **PDF:** Puppeteer (Geração de Ordens de Serviço)
- **Segurança:** CORS

## ⚙️ Pré-requisitos

- Node.js (v16 ou superior)
- MySQL Server rodando localmente ou em nuvem
- NPM ou Yarn

## 📦 Instalação

1. Clone o repositório ou baixe os arquivos.
2. Instale as dependências:

```bash
npm install express mysql2 cors multer puppeteer bcryptjs jsonwebtoken dotenv
