import { fail, recordId, requiredText, validRequestId } from './request.mjs';

export const stockAvailableColumn = `
  stock_quantity - COALESCE((
    SELECT SUM(quantity) FROM stock_reservations WHERE product_id = products.id
  ), 0) AS "stockAvailable"
`;
export const stockColumns = 'stock_quantity AS "stockQuantity", stock_minimum AS "stockMinimum",' + stockAvailableColumn;

const maxStock = 1000000000;

function units(value, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maxStock) {
    fail(400, 'Masukkan jumlah unit antara ' + minimum + ' dan 1 miliar.');
  }
  return value;
}

async function outletProduct(db, outletId, id) {
  const row = await db.get(`SELECT id,name,${stockColumns} FROM products WHERE outlet_id=? AND id=?`, [outletId, id]);
  if (!row) fail(404, 'Produk tidak ditemukan.');
  return row;
}

export function registerStockRoutes(app, db, owner) {
  const path = '/api/owner/products/:id/stock';
  app.get(path, owner, async (req, res) => {
    const product = await outletProduct(db, req.outlet.id, recordId(req.params.id));
    const movements = await db.all(`
      SELECT m.id,m.kind,m.delta,m.balance,m.note,m.created_at AS "createdAt",u.name AS employee
      FROM stock_movements m JOIN users u ON u.id=m.user_id WHERE m.product_id=?
      ORDER BY m.id DESC LIMIT 25
    `, [product.id]);
    res.json({ ...product, movements });
  });

  app.post(path, owner, async (req, res) => {
    const id = recordId(req.params.id);
    const { action, requestId } = req.body ?? {};
    if (!['initial', 'receive', 'count', 'minimum'].includes(action)) fail(400, 'Pilih tindakan stok.');
    const minimum = action === 'initial' || action === 'minimum' ? units(req.body.minimum) : null;
    const quantity = action === 'minimum' ? null : units(req.body.quantity, action === 'receive' ? 1 : 0);
    const note = action === 'count' || (action === 'receive' && req.body.note !== undefined)
      ? requiredText(req.body.note, 180, 'Catatan stok') : '';
    if (action !== 'minimum' && !validRequestId(requestId)) fail(400, 'Permintaan stok belum valid.');

    await db.transaction(async tx => {
      await tx.lockOutlet(req.outlet.id);
      const product = await outletProduct(tx, req.outlet.id, id);
      const previous = action === 'minimum' ? null : await tx.get(`
        SELECT kind,delta,balance,note FROM stock_movements WHERE product_id=? AND request_id=?
      `, [id, requestId]);
      if (previous) {
        const savedQuantity = action === 'receive' ? previous.delta : previous.balance;
        if (previous.kind !== action || savedQuantity !== quantity || previous.note !== note) {
          fail(409, 'Permintaan ini sudah dipakai untuk perubahan stok lain.');
        }
        return;
      }

      const tracked = product.stockQuantity !== null;
      if (action === 'initial' && tracked) fail(409, 'Stok awal sudah diisi. Muat ulang stok.', 'STOCK_CHANGED');
      if (action !== 'initial' && !tracked) fail(409, 'Isi stok awal terlebih dahulu.');
      if (action === 'minimum') {
        await tx.run('UPDATE products SET stock_minimum=? WHERE id=?', [minimum, id]);
        return;
      }
      if (action === 'count' && units(req.body.expectedQuantity) !== product.stockQuantity) {
        fail(409, 'Stok berubah. Periksa jumlah terbaru sebelum mengoreksi stok.', 'STOCK_CHANGED');
      }

      const balance = units(action === 'receive' ? product.stockQuantity + quantity : quantity);
      const reserved = tracked ? product.stockQuantity - product.stockAvailable : 0;
      if (balance < reserved) fail(409, 'Masih ada ' + reserved + ' unit yang ditahan. Selesaikan pembayaran yang menunggu terlebih dahulu.');
      await tx.run('UPDATE products SET stock_quantity=?,stock_minimum=COALESCE(?,stock_minimum) WHERE id=?', [balance, minimum, id]);
      await tx.run(`
        INSERT INTO stock_movements (product_id,user_id,request_id,kind,delta,balance,note,created_at)
        VALUES (?,?,?,?,?,?,?,?)
      `, [id, req.user.id, requestId, action, balance - (product.stockQuantity ?? 0), balance, note, new Date().toISOString()]);
    });
    res.json({ ok: true });
  });
}

export async function reserveStock(tx, saleId, items) {
  for (const { id, quantity } of items) {
    await tx.run('INSERT INTO stock_reservations (sale_id,product_id,quantity) VALUES (?,?,?)', [saleId, id, quantity]);
  }
}

export function releaseStock(tx, saleId) {
  return tx.run('DELETE FROM stock_reservations WHERE sale_id=?', [saleId]);
}

export async function deductReservedStock(tx, sale, timestamp) {
  const rows = await tx.all('SELECT product_id,quantity FROM stock_reservations WHERE sale_id=? ORDER BY product_id', [sale.id]);
  for (const { product_id, quantity } of rows) {
    const { stock_quantity } = await tx.get(`
      UPDATE products SET stock_quantity=stock_quantity-? WHERE id=? AND outlet_id=? RETURNING stock_quantity
    `, [quantity, product_id, sale.outlet_id]);
    await tx.run(`
      INSERT INTO stock_movements (product_id,user_id,sale_id,kind,delta,balance,created_at)
      VALUES (?,?,?,'sale',?,?,?)
    `, [product_id, sale.employee_id, sale.id, -quantity, stock_quantity, timestamp]);
  }
  if (rows.length) await releaseStock(tx, sale.id);
}
