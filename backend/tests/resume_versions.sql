-- Run on a disposable PostgreSQL database with the resume and profile tables.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
begin
  insert into auth.users(id) values(owner_id),(other_id);
  insert into user_profiles(user_id) values(owner_id),(other_id) on conflict do nothing;
  perform change_resume_version(owner_id,a,'create','{"name":"A","is_active":true,"extracted_text":"first"}');
  perform change_resume_version(owner_id,b,'create','{"name":"B","is_active":true,"extracted_text":"second"}');
  assert (select resume_text from user_profiles where user_id=owner_id) = 'second';
  assert (select count(*) from resumes where user_id=owner_id and is_active) = 1;
  assert change_resume_version(other_id,a,'activate') is null;
  assert change_resume_version(other_id,a,'delete') is null;
  begin
    perform change_resume_version(owner_id,gen_random_uuid(),'create','{"name":"Empty","is_active":true}');
    raise exception 'Expected empty resume to fail' using errcode='22000';
  exception when raise_exception then
    assert sqlerrm = 'Resume text required';
  end;
  assert (select is_active from resumes where id=b);
  assert (select count(*) from resumes where user_id=owner_id) = 2;
  perform change_resume_version(owner_id,a,'activate');
  assert (select resume_text from user_profiles where user_id=owner_id) = 'first';
  perform change_resume_version(owner_id,a,'delete');
  assert (select is_active from resumes where id=b);
  assert (select resume_text from user_profiles where user_id=owner_id) = 'second';
  perform change_resume_version(owner_id,b,'delete');
  assert (select resume_text from user_profiles where user_id=owner_id) = '';
end;
$$;
rollback;
