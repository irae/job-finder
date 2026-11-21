export const encodeJobId = (url: string) => Buffer.from(url, 'utf8').toString('base64url');
export const decodeJobId = (id: string) => Buffer.from(id, 'base64url').toString('utf8');
