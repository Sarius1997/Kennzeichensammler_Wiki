async function request(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => { throw new Error('Keine Verbindung zum Server.'); });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'Das hat nicht geklappt.');
  return data;
}
const enc = encodeURIComponent;

export const api = {
  plates: () => request('GET', '/plates'),
  overview: () => request('GET', '/overview'),
  search: (q) => request('GET', `/search?q=${enc(q)}`),
  place: (id) => request('GET', `/places/${enc(id)}`),
  plate: (code) => request('GET', `/plates/${enc(code)}`),
  vote: (id, plate, category) => request('PUT', `/places/${id}/votes/${enc(plate)}`, { category }),
  unvote: (id, plate) => request('DELETE', `/places/${id}/votes/${enc(plate)}`),
  addSpot: (spot) => request('POST', '/spots', spot),
  dropSpot: (id) => request('DELETE', `/spots/${id}`),
};
