// Manda UM e-mail de confirmação de exemplo para o ADMIN_EMAIL, usando o Resend de verdade.
// Uso: npm run email:testar        (nunca envia para outra pessoa)
import { carregarConfig } from '../server/config.js';
import { criarMailerResend } from '../server/mailer/mailers.js';
import { emailConfirmacao } from '../server/mailer/modelos.js';

const config = carregarConfig();
if (!config.resendKey) {
  console.error('RESEND_API_KEY ausente no .env.');
  process.exit(1);
}
const mailer = criarMailerResend({ chave: config.resendKey, remetente: config.remetente, responderPara: config.adminEmail });

const inicio = new Date(Date.now() + 2 * 86_400_000);
inicio.setUTCHours(17, 30, 0, 0); // 14:30 em São Paulo
const exemplo = {
  id: '00000000-0000-4000-8000-000000000000',
  inicio: inicio.toISOString(),
  fim: new Date(+inicio + 30 * 60_000).toISOString(),
  nome: 'Cliente Exemplo',
  empresa: 'Empresa de Teste',
  instagram: 'empresadeteste',
  equipe: '2-5',
  faturamento: '10k-30k',
  dor: 'Este é um e-mail de TESTE enviado pelo comando npm run email:testar.',
  sala: 'TESTE0000000000000000000000000000000000000',
};

await mailer.enviar({ para: config.adminEmail, ...emailConfirmacao(exemplo, { siteUrl: config.siteUrl }), assunto: '[TESTE] ' + emailConfirmacao(exemplo, { siteUrl: config.siteUrl }).assunto });
console.info(`E-mail de teste enviado para ${config.adminEmail} (remetente: ${config.remetente}).`);
