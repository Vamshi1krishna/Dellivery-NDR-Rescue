// Mask personal contact and address details before operator views or logging.
export function mask(text) {
  let value=String(text ?? '').slice(0,4000);
  value=value.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu,'[email hidden]');
  value=value.replace(/(?<!\p{L})(?:\+?\d[ .()-]*){7,15}(?!\p{L})/gu,'[phone hidden]');
  value=value.replace(/(?<!\d)\d{6}(?!\d)/gu,'[PIN hidden]');
  value=value.replace(/(?:https?:\/\/|www\.)\S+/giu,'[link hidden]');
  const address=/(?:\b(address|flat|floor|house|door|plot|street|road|lane|sector|apartment|landmark|pincode|pin code|near|opposite|beside|behind)\b|\b(gali|makaan|ghar ka pata)\b|पता|मकान|गली|मंज़िल|पिनकोड|முகவரி|தெரு|வீட்டு எண்)/iu.test(value);
  const detail=/\d|hidden|\b(?:near|opposite|beside|behind|landmark)\b|पास|அருகில்/iu.test(value);
  return address && detail?'[Address details hidden]':value;
}

export function maskedMessages(messages) {
  return messages.map(message=>({...message,text:mask(message.text)}));
}
