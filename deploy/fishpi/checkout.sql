-- Run once on the dedicated FishPi database after migration 0080.
-- Never overwrite an existing issuer or reactivate a paused system.
INSERT INTO users(id,provider,external_id,username,display_name,active,created_at,updated_at)
VALUES ('fishpi-issuer','system','fpc','FishPiCredit','鱼排积分',0,0,0)
ON CONFLICT(id) DO NOTHING;
INSERT INTO points_systems(id,owner_id,status,name,unit,step,issuer_name,base_url,host,intro,arrival,created_at,updated_at)
VALUES ('cf1e7400-03fb-4a3b-95e3-a261cb777000','fishpi-issuer','online','鱼排积分','FPC',100,
  'FishPi Credit','https://credit.yuis.cc','credit.yuis.cc','鱼排收银台联调','暂未开放发奖',0,0)
ON CONFLICT(id) DO NOTHING;
UPDATE points_settings SET enabled=1 WHERE id='global';
