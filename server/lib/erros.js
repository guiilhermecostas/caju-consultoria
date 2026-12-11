// Erros "esperados" que viram resposta HTTP com mensagem em português. Qualquer outro erro vira 500 genérico.

export class ErroHttp extends Error {
  constructor(status, codigo, mensagem, campos) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
    this.campos = campos; // { campo: 'mensagem' } nos erros de validação
  }
}

// Lançado pelo repositório quando o horário já tem um agendamento confirmado.
export class ConflitoHorario extends Error {
  constructor() {
    super('horario_ocupado');
  }
}
