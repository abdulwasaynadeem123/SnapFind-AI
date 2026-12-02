insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('screenshots', 'screenshots', false, 26214400, array['image/png','image/jpeg','image/webp','image/gif'])
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "snapfind_screenshots_select_own" on storage.objects;
drop policy if exists "snapfind_screenshots_insert_own" on storage.objects;
drop policy if exists "snapfind_screenshots_update_own" on storage.objects;
drop policy if exists "snapfind_screenshots_delete_own" on storage.objects;

create policy "snapfind_screenshots_select_own" on storage.objects
for select to authenticated
using (bucket_id = 'screenshots' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "snapfind_screenshots_insert_own" on storage.objects
for insert to authenticated
with check (bucket_id = 'screenshots' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "snapfind_screenshots_update_own" on storage.objects
for update to authenticated
using (bucket_id = 'screenshots' and (storage.foldername(name))[1] = (select auth.uid())::text)
with check (bucket_id = 'screenshots' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "snapfind_screenshots_delete_own" on storage.objects
for delete to authenticated
using (bucket_id = 'screenshots' and (storage.foldername(name))[1] = (select auth.uid())::text);
