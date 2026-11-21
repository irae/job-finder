export const encodeJobId = (url: string) => Buffer.from(url, 'utf8').toString('base64url');
export function decodeJobId(id: string) {
  const url = Buffer.from(id, 'base64url').toString('utf8');
  return encodeJobId(url) === id ? url : '';
}
