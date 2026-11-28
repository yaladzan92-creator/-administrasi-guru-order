import { CLASS, MULTI, SINGLE, readProducts, validateProduct } from './order-contract.mjs';

const catalogSkus = new Set([SINGLE, CLASS, MULTI]);

// The reader must return a current, server-synced manifest envelope.
async function currentProducts(readManifest) {
  const products = readProducts((await readManifest()).products);
  if (!products.length) throw new Error('Empty catalog');
  return products;
}

function json(body, status, corsHeaders) {
  const headers = new Headers(corsHeaders);
  headers.set('Cache-Control', 'no-store');
  return Response.json(body, { status, headers });
}

// Call after the existing origin check, with the existing CORS headers.
export async function catalogResponse(readManifest, corsHeaders) {
  try {
    return json({ products: await currentProducts(readManifest) }, 200, corsHeaders);
  } catch {
    return json({ error: 'Katalog produk belum tersedia.' }, 503, corsHeaders);
  }
}

// Call with the existing parsed form_data before any token consumption or order write.
export async function rejectUnavailableProduct(formData, readManifest, corsHeaders) {
  if (!catalogSkus.has(formData?.package_code)) return null;
  let products;
  try {
    products = await currentProducts(readManifest);
  } catch {
    return json({ error: 'Katalog produk belum tersedia.' }, 503, corsHeaders);
  }
  try {
    validateProduct(products, formData);
    return null;
  } catch {
    return json({ error: 'Pilihan produk tidak tersedia dalam katalog.' }, 422, corsHeaders);
  }
}
