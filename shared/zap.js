// Chave para comparar números de WhatsApp entre o CRM (sempre com 55 + DDD) e as conversas (o número que o WhatsApp usa).
// Celulares brasileiros antigos aparecem sem o "9" depois do DDD; a chave sempre o inclui, então os dois lados batem.

/** Só dígitos; celular BR de 8 dígitos (começa com 6-9) ganha o 9. Devolve '' se não parece telefone. */
export function chaveZap(numero) {
  let d = String(numero ?? '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`; // só DDD + número: é brasileiro
  const m = /^55(\d{2})([6-9]\d{7})$/.exec(d);
  if (m) d = `55${m[1]}9${m[2]}`;
  return /^\d{10,15}$/.test(d) ? d : '';
}
