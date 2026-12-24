# Evotor Cloud contracts

Canonical DTO contracts for Evotor Cloud API endpoints used by 6.7 Coffee.

Sources (checked 2026-12-24):
- https://developer.evotor.ru/docs/rest_api_scheme_documents.html
- https://developer.evotor.ru/docs/rest_api_get_store_documents.html
- https://developer.evotor.ru/docs/rest_api_get_store_products.html
- https://developer.evotor.ru/docs/rest_api_get_store_product_groups.html
- https://developer.evotor.ru/docs/rest_employees.html
- https://developer.evotor.ru/docs/rest_stores.html
- https://developer.evotor.ru/docs/rest_smart_terminals.html

Rules:
- field names and types match the endpoint/version exactly (`close_date`, `parent_id`, `last_name`, ...);
- `FPRINT`, `ProductUuid`, `Transaction` and other fields from different APIs are not mixed into these Cloud contracts;
- unknown fields are preserved with `.passthrough()`;
- internal 6.7 fields (`rawJson`, `tenant_id`, `unit_cost_kop`, ...) live outside this directory.
