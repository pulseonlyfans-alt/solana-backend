import express from 'express';
import cors from 'cors';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const app = express();

app.use(cors({
  origin: [
    'http://localhost:3000',
    'https://unsurprised-nonacidic-sheree.ngrok-free.dev',
    'https://major-foxes-battle.loca.lt'
  ],
  credentials: true
}));

app.use(express.json());

const connection = new Connection(
  process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com',
  'confirmed'
);

const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' 
    ? { rejectUnauthorized: false } 
    : undefined,
  user: process.env.DB_USER || 'toddrichter',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'solana_payments',
  password: process.env.DB_PASSWORD || '',
  port: parseInt(process.env.DB_PORT || '5432'),
});

const USDC_MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const DELEGATE_KEYPAIR = Keypair.generate();
const VAULT_KEYPAIR = Keypair.generate();

console.log('\n🚀 BACKEND STARTING');
console.log('------------------------------------');
console.log('Delegate Public Key:', DELEGATE_KEYPAIR.publicKey.toString());
console.log('Vault Public Key:   ', VAULT_KEYPAIR.publicKey.toString());
console.log('USDC Mint:          ', USDC_MINT.toString());
console.log('------------------------------------\n');

db.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('❌ Database connection failed:', err.message);
  } else {
    console.log('✅ Database connected:', res.rows[0].now);
  }
});

app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    message: 'Backend is running!',
    network: 'devnet',
    mode: 'simulation'
  });
});

app.post('/api/sessions/create', async (req, res) => {
  try {
    const { publicKey, signature, sessionData } = req.body;
    const userPublicKey = new PublicKey(publicKey);

    console.log('📝 Creating session for:', publicKey);

    const message = new TextEncoder().encode(JSON.stringify(sessionData, null, 2));
    const isValid = nacl.sign.detached.verify(
      message, 
      bs58.decode(signature), 
      userPublicKey.toBytes()
    );

    if (!isValid) {
      console.log('❌ Invalid signature');
      return res.status(400).json({ error: 'Invalid signature' });
    }

    const sessionId = bs58.encode(Buffer.from(bs58.decode(signature).slice(0, 32)));

    await db.query(
      `INSERT INTO sessions (session_id, user_wallet, signature, max_amount_per_week, expires_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (session_id) DO NOTHING`,
      [sessionId, publicKey, signature, sessionData.maxAmountPerWeek, new Date(sessionData.expiresAt)]
    );

    console.log('✅ Session created:', sessionId);

    res.json({ success: true, sessionId, message: 'Session created!' });
  } catch (error: any) {
    console.error('❌ Session error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/usage/charge', async (req, res) => {
  try {
    const { userWallet, amount, description } = req.body;

    console.log(`\n💰 Charge Request: ${amount} USDC from ${userWallet}`);

    const sessionResult = await db.query(
      `SELECT * FROM sessions WHERE user_wallet = $1 AND is_active = TRUE LIMIT 1`,
      [userWallet]
    );

    if (sessionResult.rows.length === 0) {
      console.log('❌ No active session');
      return res.status(400).json({ error: 'No active session' });
    }

    const session = sessionResult.rows[0];
    const currentUsage = parseFloat(session.amount_used_this_week) || 0;
    const newTotal = currentUsage + amount;

    if (newTotal > session.max_amount_per_week) {
      console.log('❌ Weekly limit exceeded');
      return res.status(400).json({ error: 'Weekly limit exceeded' });
    }

    const signature = "SIM_" + Date.now() + "_" + Math.random().toString(36).substring(2, 15);

    await db.query(
      `UPDATE sessions SET amount_used_this_week = amount_used_this_week + $1 WHERE session_id = $2`,
      [amount, session.session_id]
    );

    await db.query(
      `INSERT INTO transactions (session_id, user_wallet, amount, tx_signature, status, description)
       VALUES ($1, $2, $3, $4, 'completed', $5)`,
      [session.session_id, userWallet, amount, signature, description]
    );

    console.log(`✅ Charge successful! Signature: ${signature}\n`);

    res.json({
      success: true,
      signature,
      amount,
      totalUsedThisWeek: newTotal
    });

  } catch (error: any) {
    console.error('❌ Charge error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/sessions/status/:wallet', async (req, res) => {
  const result = await db.query(
    `SELECT * FROM sessions WHERE user_wallet = $1 AND is_active = TRUE LIMIT 1`,
    [req.params.wallet]
  );
  res.json({ hasActiveSession: result.rows.length > 0, session: result.rows[0] });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`✅ Backend running on http://localhost:${PORT}\n`);
});