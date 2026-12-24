-- The demo data of the two fictional companies. It lives in a function (the demo_reset
-- migration), so that public.reset_demo() can put it back.
select private.seed_demo();
