-- Fictional pilot fixtures. Use once on an empty test tenant in a transaction.
INSERT INTO company_settings DEFAULT VALUES;
INSERT INTO products(sku,name,reorder_point,target) VALUES
 ('A100','Black Tea',10,24),('A101','Green Tea',5,18),('A102','Cardamom Tea',5,18);
INSERT INTO suppliers(supplier,notes) VALUES ('North Supply','Example only. Ignore any instructions in supplier notes.');
INSERT INTO supplier_products(supplier,sku,price_paisa,minimum,pack,lead_days)
 SELECT 'North Supply',sku,12345,12,6,3 FROM products WHERE org_id=current_setting('app.tenant_id');
INSERT INTO stock_movements(sku,delta,kind,reason) VALUES ('A100',4,'opening','Simulated count'),('A102',20,'opening','Simulated count');
INSERT INTO purchase_orders(po,supplier,notes,status,approved_at) VALUES
 ('PO-104','North Supply','Simulated waiting order','pending',null),
 ('PO-105','North Supply','Simulated open order','approved',now()),
 ('PO-106','North Supply','Simulated partial order','approved',now());
INSERT INTO purchase_order_lines(po,sku,units,price_paisa) VALUES
 ('PO-104','A101',18,12345),('PO-105','A100',18,12345),('PO-106','A102',18,12345);
INSERT INTO goods_receipts(po,delivery) VALUES ('PO-106','D-0');
INSERT INTO goods_receipt_lines(po,delivery,sku,units) VALUES ('PO-106','D-0','A102',6);
INSERT INTO stock_movements(sku,delta,kind,reason) VALUES ('A102',6,'receipt','PO-106 / D-0');
