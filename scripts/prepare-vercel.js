// A stable runtime secret preserves sessions across deployments and stays out of artifacts.
if (process.env.VERCEL && !/^[a-f\d]{64}$/i.test(process.env.DESK_DEMO_KEY || '')) {
  throw new Error('Set DESK_DEMO_KEY to a stable 32-byte hex secret in Vercel');
}
console.log(process.env.VERCEL ? 'Vercel demo key configuration validated.' : 'Local build ready.');
