/** На workers.dev заголовка cf-ipcountry может не быть, поэтому страну даёт request.cf, а заголовок клиента стирается. */
export function trustedRequest(request: Request, country: string | undefined): Request {
  const headers = new Headers(request.headers);
  headers.delete("cf-ipcountry");
  if (country) headers.set("cf-ipcountry", country);
  return new Request(request, { headers });
}
