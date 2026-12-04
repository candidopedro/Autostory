// Erros do StoryCraft. `publicMessage` é o único texto que chega ao usuário (B8: sem prompt, chave,
// nome do modelo ou texto da resposta).
class StoryError extends Error {
  constructor(code, publicMessage, status = 400) {
    super(code);
    this.code = code;
    this.publicMessage = publicMessage;
    this.status = status;
  }
}

const MSG = {
  type: 'Envie uma foto JPEG, PNG ou WebP.',
  size: 'A foto passa de 10 MB. Envie uma versão menor.',
  dims: 'A foto precisa ter entre 320 e 8000 pixels de largura e de altura.',
  animated: 'Fotos animadas não são aceitas. Envie uma imagem estática.',
  corrupt: 'Não foi possível ler essa foto. Ela pode estar corrompida.',
  consent: 'Confirme que você tem o direito de usar essa imagem.',
  blocked: 'Essa foto não pode ser usada para gerar um story.',
  rate: 'Muitas gerações seguidas. Aguarde alguns minutos e tente de novo.',
  busy: 'O serviço está ocupado. Tente de novo em instantes.',
  internal: 'Não foi possível gerar o story. Tente de novo.',
};

const userError = (code, status) => new StoryError(code, MSG[code] || MSG.internal, status);

// Erros vindos da chamada ao modelo (nunca expostos ao usuário).
class ModelBlocked extends Error {} // bloqueio de segurança: final, sem nova tentativa (B7)
class ModelTransient extends Error {} // 429 / 5xx / timeout: pode tentar de novo (B8)
class ModelInvalid extends Error {} // fora do schema, resposta estranha: fallback (B4/B8)

module.exports = { StoryError, userError, ModelBlocked, ModelTransient, ModelInvalid, MSG };
