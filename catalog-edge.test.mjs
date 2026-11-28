import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogResponse, rejectUnavailableProduct } from './catalog-edge.mjs';

const product = { level: 'SD', grade: 4, subject: 'Matematika', academic_year: '2026/2027' };
const order = { ...product, package_code: 'ADM-SINGLE' };
const cors = { 'Access-Control-Allow-Origin': 'https://yaladzan92-creator.github.io', Vary: 'Origin' };
const read = async () => ({ products: [{ ...product, dockerPath: '/private/file.zip', sha256: 'private' }] });
const unavailable = async () => { throw new Error('Private storage error'); };

test('GET response emits only the four public fields and keeps existing CORS', async () => {
  const response = await catalogResponse(read, cors);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), cors['Access-Control-Allow-Origin']);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { products: [product] });
});

test('GET fails closed for missing, empty and unreadable manifests', async () => {
  for (const reader of [async () => ({}), async () => ({ products: [] }), unavailable]) {
    const response = await catalogResponse(reader, cors);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Katalog produk belum tersedia.' });
  }
});

test('POST catalog guard rejects missing products and fails closed if catalog is down', async () => {
  assert.equal(await rejectUnavailableProduct(order, read, cors), null);
  assert.equal((await rejectUnavailableProduct({ ...order, subject: 'Biologi' }, read, cors)).status, 422);
  assert.equal((await rejectUnavailableProduct(order, unavailable, cors)).status, 503);
});

test('POST legacy order remains independent of catalog health', async () => {
  const reader = () => assert.fail('Legacy request must not read catalog');
  assert.equal(await rejectUnavailableProduct({ package_code: 'SD-PJOK-1-6' }, reader, cors), null);
});
