-- 083: реквизиты продавца для клиентского приложения.
--
-- По закону (ст. 10 ЗоЗПП, правила дистанционной торговли) гость должен видеть реквизиты
-- продавца: наименование, ИНН, ОГРН/ОГРНИП, адрес. Раньше в PWA стоял свободный текст
-- `app_settings.seller_info` с заглушкой «уточняйте в кофейне», и в админке его нельзя было
-- отредактировать вовсе.
--
-- Расширяем существующий справочник юрлиц (он уже несёт ИНН, СНО и НДС для кассы) —
-- новые поля только добавляются, старые данные не переписываются.
ALTER TABLE organizations ADD COLUMN ogrn TEXT NULL;
ALTER TABLE organizations ADD COLUMN legal_address TEXT NULL;
ALTER TABLE organizations ADD COLUMN phone TEXT NULL;
ALTER TABLE organizations ADD COLUMN email TEXT NULL;
ALTER TABLE organizations ADD COLUMN website TEXT NULL;
-- Банковские реквизиты — свободный текст (р/с, банк, БИК, к/с), нужны для договоров,
-- в приложении показываются только если заполнены.
ALTER TABLE organizations ADD COLUMN bank_details TEXT NULL;
