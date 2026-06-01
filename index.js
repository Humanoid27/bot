/**
 * SOURCE CODE: index.js
 * WhatsApp AI Bot Pencatatan Keuangan Automatis
 * Menggunakan @whiskeysockets/baileys & Supabase Client & @google/genai
 * Siap dideploy langsung ke Render.com!
 */

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { createClient } = require('@supabase/supabase-js');
const { GoogleGenAI, Type } = require('@google/genai');
const qrcode = require('qrcode-terminal');
const dotenv = require('dotenv');

dotenv.config();

// 1. Inisialisasi Supabase Client
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error("Gagal memulai: Kredensial SUPABASE_URL atau SUPABASE_ANON_KEY belum dikonfigurasi.");
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey);

// 2. Inisialisasi Gemini Client
const geminiKey = process.env.GEMINI_API_KEY;
if (!geminiKey) {
  console.error("Gagal memulai: Kredensial GEMINI_API_KEY belum dikonfigurasi.");
  process.exit(1);
}
const ai = new GoogleGenAI({ apiKey: geminiKey });

// Fungsi Pembantu: Parsing Tanggal Hari Ini
function getTodayDateString() {
  const d = new Date();
  return d.toISOString().split('T')[0];
}

// Fungsi utama memproses pesan dengan Gemini AI
async function processMessageWithAI(messageText, dbContext, currentBalance) {
  try {
    const today = getTodayDateString();
    
    const systemInstruction = `Anda adalah "Asisten Keuangan Bot AI", sebuah AI Whatsapp Bot yang dapat membantu pengguna melakukan pencatatan keuangan: pengeluaran (EXPENSE) dan pemasukan (INCOME).
Anda mendeteksi maksud user, lalu memformat jawaban menjadi pesan WhatsApp chat yang ramah, interaktif, menggunakan format WhatsApp Markdown (gunakan asterisk * untuk tebal, e.g., *Berhasil mencatat!*, coret, miring, dll.), sertakan emoji yang relevan (💸, 💰, 📊, 📆, dll.).

Tugas Utama Anda:
1. Menambahkan Transaksi baru: Deteksi jika user melaporkan pengeluaran atau pemasukan (contoh: "kemarin beli bensin 20 ribu", "dapat gaji 5 juta", "jajan siomay 15000 rupiah").
   - Deteksi jumlah nominal otomatis terjemahkan singkatan (misal '20rb' atau '20k' atau '20 ribu' jadi 20000, '5jt' atau '5 juta' jadi 5000000).
   - Tentukan jenis: INCOME (pemasukan) atau EXPENSE (pengeluaran).
   - Masukkan ke kategori standar: 'Makanan & Minuman', 'Transportasi', 'Belanja', 'Tagihan', 'Gaji', atau 'Lainnya'.
   - Extrapolasi deskripsi singkatnya.
   - Deteksi tanggal jika dinyatakan ("kemarin" -> tanggal kemarin, default tanggal hari ini adalah ${today}).

2. Memberikan ringkasan / summary / tanya jawab seputar transaksi yang ada di databases.
   - Anda diberikan daftar data dari database Supabase (lihat DB Context).
   - Jawab pertanyaan tentang keuangan mereka, misal "Berapa saldo tersisa?", "Pengeluaran untuk makan berapa?", "Berapa total pemasukan bulan ini?", dll.

Gunakan RESPONSE SCHEMA JSON untuk memetakan tanggapan Anda.`;

    const contents = `Waktu Sistem Hari Ini: ${today}
Saldo Tersisa Sekarang: Rp ${parseFloat(currentBalance).toLocaleString("id-ID")}

DB Context (Transaksi yang Tercatat di Supabase saat ini):
${dbContext}

Pesan Pengguna di WhatsApp: "${messageText}"`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            whatsappResponse: {
              type: Type.STRING,
              description: "Pesan balasan ramah yang siap dikirim kembali ke WhatsApp dengan emoji dan format WhatsApp.",
            },
            action: {
              type: Type.STRING,
              description: "Tindakan yang harus dieksekusi: 'ADD' atau 'NONE'",
            },
            transactionData: {
              type: Type.OBJECT,
              description: "Data transaksi jika action adalah 'ADD'. Isinya null jika action 'NONE'.",
              properties: {
                type: { type: Type.STRING, description: "'INCOME' atau 'EXPENSE'" },
                amount: { type: Type.NUMBER },
                category: { type: Type.STRING },
                description: { type: Type.STRING },
                date: { type: Type.STRING }
              },
              required: ["type", "amount", "category", "description", "date"],
            }
          },
          required: ["whatsappResponse", "action"],
        },
      },
    });

    return JSON.parse(response.text || "{}");
  } catch (err) {
    console.error("Gagal memanggil Gemini:", err);
    return {
      whatsappResponse: "⚠️ Maaf, asisten AI sedang sibuk. Silakan coba beberapa saat lagi.",
      action: "NONE"
    };
  }
}

// 3. Memulai Koneksi WhatsApp
async function connectToWhatsApp() {
  // Gunakan autentikasi berbasis file untuk menyimpan status login (QR Code session)
  const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false, // Kita cetak manual menggunakan qrcode-terminal
  });

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('--- SCAN QR UNTUK TAUTKAN WHATSAPP BOT ANDA ---');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const shouldReconnect = (lastDisconnect.error)?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Koneksi terputus karena ', lastDisconnect.error, ', mencoba menghubungkan kembali: ', shouldReconnect);
      if (shouldReconnect) {
        connectToWhatsApp();
      }
    } else if (connection === 'open') {
      console.log('Koneksi WhatsApp Bot Berhasil Dibuka!');
    }
  });

  sock.ev.on('creds.update', saveCreds);

  // 4. Menangani Pesan Masuk
  sock.ev.on('messages.upsert', async (m) => {
    const msg = m.messages[0];
    if (!msg.message || msg.key.fromMe) return; // Abaikan jika kosong atau pesan dari bot sendiri

    const jid = msg.key.remoteJid;
    const messageText = msg.message.conversation || msg.message.extendedTextMessage?.text;

    if (!messageText) return;

    console.log(`Menerima pesan dari ${jid}: "${messageText}"`);

    // Kirim indikator sedang mengetik
    await sock.sendPresenceUpdate('composing', jid);

    try {
      // Ambil transaksi yang sudah ada dari Supabase sebagai database context kueri
      const { data: transactions, error: fetchErr } = await supabase
        .from('transactions')
        .select('*')
        .order('date', { ascending: false });

      if (fetchErr) throw fetchErr;

      // Hitung Saldo Total
      let currentBalance = 0;
      transactions.forEach(t => {
        if (t.type === 'INCOME') currentBalance += parseFloat(t.amount);
        else currentBalance -= parseFloat(t.amount);
      });

      // Format data untuk input Gemini
      const dbContext = transactions.length > 0 
        ? transactions.map(t => `- [${t.date}] ${t.type === 'INCOME' ? 'PEMASUKAN' : 'PENGELUARAN'} - Rp ${parseFloat(t.amount).toLocaleString('id-ID')} | Kategori: ${t.category} | Deskripsi: ${t.description || '-'}`).join('\n')
        : "Belum ada transaksi.";

      // Panggil AI parser
      const aiResult = await processMessageWithAI(messageText, dbContext, currentBalance);

      // Jika keputusannya 'ADD', simpan ke database Supabase
      if (aiResult.action === 'ADD' && aiResult.transactionData) {
        const { type, amount, category, description, date } = aiResult.transactionData;
        const { error: insertErr } = await supabase
          .from('transactions')
          .insert([{ type, amount, category, description, date }]);

        if (insertErr) {
          console.error("Gagal simpan ke Supabase:", insertErr);
          await sock.sendMessage(jid, { text: "⚠️ Gagal menyimpan ke database Supabase. Hubungi admin." });
          return;
        }
      }

      // Kirim balasan ke user di WhatsApp
      await sock.sendMessage(jid, { text: aiResult.whatsappResponse });

    } catch (err) {
      console.error("Gagal memproses urutan respon:", err);
      await sock.sendMessage(jid, { text: "⚠️ Terjadi kesalahan internal dalam memproses pencatatan keuangan Anda." });
    }
  });
}

connectToWhatsApp().catch(err => console.error("Kritikal error koneksi:", err));
