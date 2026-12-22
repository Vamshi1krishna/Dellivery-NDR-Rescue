import { get, put, list, BlobPreconditionFailedError } from '@vercel/blob';

export class StoreConflict extends Error {}

function report(operation,error) {
  const message=String(error?.message || '').toLowerCase();
  const category=/credential|token|oidc|auth/.test(message)?'credentials':
    /precondition|etag|match/.test(message)?'condition':
    /rate|limit/.test(message)?'rate_limit':
    /forbidden|permission|denied/.test(message)?'permission':'other';
  console.error(JSON.stringify({event:'blob_failure',operation,category,type:error?.constructor?.name || 'Error'}));
}

// Read directly from origin so ETags reflect the latest committed value.
export class PrivateBlobStore {
  async list(prefix,cursor,limit=50) {
    return list({prefix,limit,...(cursor?{cursor}:{})});
  }
  async read(path) {
    try {
      const result=await get(path,{access:'private',useCache:false});
      if (!result) return null;
      // The private read proxy can return a weak HTTP ETag. Conditional writes
      // require the underlying storage ETag, without the HTTP weakness prefix.
      const etag=result.blob.etag?.replace(/^W\//,'');
      return {bytes:Buffer.from(await new Response(result.stream).arrayBuffer()),etag};
    } catch (error) { report('read',error); throw error; }
  }
  async write(path,bytes,etag=null) {
    try {
      const result=await put(path,bytes,{access:'private',addRandomSuffix:false,
        allowOverwrite:!!etag,contentType:'application/octet-stream',
        ...(etag?{ifMatch:etag}:{})});
      return result.etag;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) throw new StoreConflict();
      // An existing pathname on a create is also a concurrency conflict.
      if (!etag && await this.read(path)) throw new StoreConflict();
      report('write',error);
      throw error;
    }
  }
}
