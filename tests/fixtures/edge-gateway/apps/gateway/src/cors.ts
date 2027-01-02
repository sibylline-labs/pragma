export const allow = (headers: Headers, origin: RegisteredOrigin) => headers.set("access-control-allow-origin", origin);
