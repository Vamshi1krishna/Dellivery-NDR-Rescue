import { createHmac, timingSafeEqual } from 'node:crypto';

const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const tag=(id,key)=>createHmac('sha256',key).update('dellivery-chat-capability-v1:').update(id).digest();

// The UUID identifies the case. The 256-bit authentication tag grants access.
export function issueChatCapability(id,key) {
  if (!uuid.test(id || '')) throw new Error('Invalid conversation ID');
  const bytes=Buffer.from(id.replaceAll('-',''),'hex');
  return Buffer.concat([bytes,tag(bytes,key)]).toString('base64url');
}
export function readChatCapability(token,key) {
  if (typeof token!=='string' || !/^[A-Za-z0-9_-]{64}$/.test(token)) return null;
  const bytes=Buffer.from(token,'base64url'), id=bytes.subarray(0,16), supplied=bytes.subarray(16);
  if (bytes.length!==48 || !timingSafeEqual(supplied,tag(id,key))) return null;
  const hex=id.toString('hex');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
