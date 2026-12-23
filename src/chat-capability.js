import { createHmac, timingSafeEqual } from 'node:crypto';

const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const tag=(payload,key)=>createHmac('sha256',key).update('dellivery-chat-capability-v2:').update(payload).digest();
export const CHAT_LIFETIME_MS=24*60*60*1000;

// Capabilities expire and are signed with a key scoped to their channel.
export function issueChatCapability(id,key,{expiresAt=Date.now()+CHAT_LIFETIME_MS}={}) {
  if (!uuid.test(id || '')) throw new Error('Invalid conversation ID');
  const bytes=Buffer.from(id.replaceAll('-',''),'hex');
  if (!Number.isSafeInteger(expiresAt) || expiresAt<=0) throw new Error('Invalid expiry');
  const expiry=Buffer.alloc(8); expiry.writeBigUInt64BE(BigInt(expiresAt));
  const payload=Buffer.concat([bytes,expiry]);
  return Buffer.concat([payload,tag(payload,key)]).toString('base64url');
}
export function readChatCapability(token,key,{now=Date.now()}={}) {
  if (typeof token!=='string' || !/^[A-Za-z0-9_-]{75}$/.test(token)) return null;
  const bytes=Buffer.from(token,'base64url');
  if (bytes.length!==56 || bytes.toString('base64url')!==token) return null;
  const payload=bytes.subarray(0,24), id=bytes.subarray(0,16), supplied=bytes.subarray(24);
  if (!timingSafeEqual(supplied,tag(payload,key)) ||
      bytes.readBigUInt64BE(16)<=BigInt(now)) return null;
  const hex=id.toString('hex');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
