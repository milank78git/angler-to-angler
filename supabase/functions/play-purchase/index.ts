// The free service has no receipt or checkout endpoints.
Deno.serve(() => new Response(null, {status: 410}));
