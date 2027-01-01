# Security posture

## One student cannot read another's records

Three things have to agree before a private row is returned:

1. The route checks who is signed in (`guard` in `lib/http/api.ts`).
2. The query filters by that student's id.
3. The database refuses any other student's rows, even if step 2 is forgotten.

Step 3 works like this. `lib/db/as-student.ts` opens a transaction, names the student in
`app.current_user_id` and switches to the role `jt_student`. That role cannot sign in, does not
bypass row-level security, and has access to the 13 private tables below only. Two rules apply:

- `own_rows`: the row must belong to the named student. With no student named, there are no rows.
- `own_links`: a subject, import, grade or attendance record can only point to the student's own
  term, subject and import. Foreign keys alone do not check that.

Both settings are local to the transaction, so nothing is left on a pooled connection.

- `studentDb(userId)` runs each query this way. `asStudent(userId, tx => ...)` runs several together.
- `tests/platform-enhancements.test.mjs` fails if new code reaches these tables another way. The few
  reads that are meant to cross students are listed there.
- `tests/student-rows-owner.integration.test.mjs` and `tests/student-rows-limited.integration.test.mjs`
  try to read, change, delete, plant, hand over and link to another student's rows in every private
  table, once connected as the owner and once with a login that only has `jt_site`.
- `e2e/privacy.spec.mjs` does the main ones on records made through the site.

## Who may use each table

There are two roles. Neither can sign in.

- **`jt_student`**: the site while it works for one student.
- **`jt_site`**: the site the rest of the time. The live site does **not** use it yet: it connects as
  the owner, `neondb_owner`, which skips row rules. See [the switch](#switching-the-site-to-its-own-login).

"Code" below means the route decides, with `guard` or `isModerator`; the database allows it for any row.

### Private to one student

| Table | Owner key | Who reads | Who writes | `jt_site` besides |
| --- | --- | --- | --- | --- |
| `AcademicTerm` | `userId` | The student | The student | Nothing |
| `StudentSubject` | `userId`, own term | The student | The student | Nothing |
| `AcademicImport` | `userId`, own term | The student | The student | Nothing |
| `GradeRecord` | `userId`, own subject, term, import | The student | The student | Nothing |
| `AttendanceSnapshot` | `userId`, own subject, term, import | The student | The student | Nothing |
| `UserSyncItem` | `userId` | The student | The student | Nothing |
| `JobApplication` | `userId` | The student | The student | Nothing |
| `ResumeVersion` | `userId` | The student | The student | Nothing |
| `Notification` | `userId` | The student | The student; the site sends | Add, not read |
| `UserPreference` | `userId` | The student | The student | Read: who turned notices off |
| `RoomShare` | `userId` | The student | The student | Read: free rooms, shown as counts |
| `BatchTimetable` | `userId` | The student | The student | Read: shown to the batch, no name |
| `VaultVote` | `userId` | The student | The student | Read: totals |
| `DiscussionVote` | `userId` | The student | The student | Read: totals |

### Everything else

`jt_student` has no access to these. `jt_site` can read and write them all, except where noted.

| Table | Owner key | Who reads | Who writes |
| --- | --- | --- | --- |
| `User` | `id` | The student; name and public profile to others; admins | The student; first sign-in creates it; admins change roles |
| `Discussion`, `DiscussionReply` | `authorId` | Everyone, unless hidden | The author; moderators hide |
| `DiscussionReport` | `reporterId` | Moderators | Any student adds; moderators resolve |
| `PlacementExperience` | `authorId` | Everyone once approved | The author; moderators approve |
| `Company` | none | Everyone | Made with a placement experience |
| `Resource` | `uploaderId` | Everyone once approved | The uploader while pending; moderators |
| `ResourceSubmission` | `uploaderId` | The uploader; everyone once a file in it is approved; moderators | The uploader |
| `ResourceReport` | `reporterId` | Moderators | Any student adds; moderators resolve |
| `TeacherCabin` | `submittedById` | Everyone once approved | A student suggests; moderators approve |
| `Hackathon` | `submittedById` | Everyone once approved; name and email to admins | A student or feed asks; admins |
| `Announcement`, `CampusEvent`, `Club`, `Opportunity`, `Exam` | none | Everyone once published | Admins |
| `MessMenu` | none | Everyone | Moderators |
| `Campus`, `Branch`, `Curriculum`, `CurriculumSubject`, `Subject` | none | Everyone | The site, as profiles are filled in |
| `DriveAccount` | none | Admins; the token is encrypted and never sent out | Admins and the Drive sync |
| `DriveFolder`, `DriveFile` | none | Everyone for published files | Admins and the Drive sync |
| `VaultSubjectOpen` | none | The site; counts only | The site |
| `IdempotencyRecord` | hashed key | The site | The site; kept for minutes |
| `AuditEvent` | `actorId` | Nobody through the site | Added only. `jt_site` cannot change an entry, and can delete only questions kept with a rating of Topper's answer |
| `_prisma_migrations` | none | The owner | The owner; `jt_site` has no access |

**A new table** gets nothing by default. Add it to its migration (row-level security on, a grant, a
policy), to the lists in `tests/fixtures/student-rows-suite.mjs`, and to this page. The tests fail
until the lists match the database.

**What this does not cover.** For the second group the checks in the code are the control, whichever
login the site uses. Until the switch below, a mistake in the code could also read a private table
as the owner; the test above is what catches that.

## Deleting an account

`lib/db/erase-account.mjs` deletes the account in one transaction. Every private row goes with it.
Posts, replies, uploads and placement experiences stay without an author. The name and email typed on a
hackathon request, and questions kept with a rating of an answer, are removed too. Other audit entries
stay, without the person. Backups made earlier keep the data until they expire (14 days).

## Uploads

A file is accepted only if it is in the upload folder with the expected size and type, and begins the
way that type does (`lib/files/file-signature.mjs`). Direct uploads also require a trusted private HTTPS scanning service.
Set server-only UPLOAD_SCAN_URL and UPLOAD_SCAN_TOKEN. The service must accept a raw binary
POST with bearer authentication (up to 20 MiB), scan for malware and inspect the actual document
format including Office archive structure. Return HTTP 200 and JSON with clean set to true and
detectedMime set to the verified MIME type only after both checks pass. Test with a harmless
fixture in preview. Missing configuration blocks new direct uploads. Unavailable or negative
verdicts prevent verification and approval. External links are outside this scan.

Vercel production npm builds run scripts/check-deployment.mjs. Rehearse with
node scripts/check-deployment.mjs using preview credentials first. It checks the runtime
role, Redis PING and scanner configuration (not a real scan). Configure the limited login
below and both Upstash secrets before promotion. Production counters refuse requests if
Redis is missing. Roll back to the previous deployment if necessary.

## Switching the site to its own login

**Not done, and not approved yet.** Until the owner of the project decides to, the live site keeps
connecting as `neondb_owner`. Migration `20261229000500_site_role` only prepares the role; applying it
changes nothing for the running site.

What it gains: if a query forgets to act as the student, the database refuses it instead of returning
everyone's rows. The site can also no longer change the database's structure or rewrite the audit log.

1. Deploy this version of the site and apply its migrations as described in `docs/operations.md`,
   with the owner's direct connection string. Take a Neon snapshot first. `/api/health` must say `ok`.
2. Make a Neon branch of production to rehearse on. Do steps 3 to 6 there with a preview deployment, then
   delete the branch and repeat them on production.
3. In the Neon SQL Editor, signed in as `neondb_owner`, create the login. Use SQL, not the **Add role**
   button: roles made with the button skip row rules.

   ```sql
   CREATE ROLE jt_web NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
   GRANT jt_site TO jt_web;
   ```

4. Give it a password that nobody has typed into a file or chat. Neon can only reset a password that
   exists, so set a long random throwaway one first, with the login still off:

   ```sql
   ALTER ROLE jt_web PASSWORD '<throwaway: 40 random characters>';
   ```

   Then reset it under **Roles** in the Neon Console, which makes the real one, copy that straight into the
   connection string in step 6, and turn the login on:

   ```sql
   ALTER ROLE jt_web LOGIN;
   ```

5. Check it. The answer must be `f, f, f, t, t`:

   ```sql
   SELECT rolsuper, rolbypassrls, rolcreaterole,
          pg_has_role('jt_web', 'jt_site', 'USAGE'), pg_has_role('jt_web', 'jt_student', 'SET')
   FROM pg_roles WHERE rolname = 'jt_web';
   ```

6. In the Vercel project, note where the current `DATABASE_URL` is kept, then change only that variable
   to the same **pooled** address with `jt_web` and its password. Keep the owner's string for migrations and
   for the backup workflow: `jt_web` can do neither. Redeploy, because variables apply to new deployments.
7. Check `/api/health`, then: sign in with a new account, open Academics and save a grade, change a
   setting, post and delete a question, and open the admin page. Look for `permission denied` in the logs
   for a day. Any such line names a table the site needs and does not have; roll back and fix it.

### Rolling back

1. Put the owner's connection string back in `DATABASE_URL` and redeploy. No data changes, and nothing
   in the database has to be undone. `vercel rollback` also works, because the previous deployment
   keeps the previous value.
2. Turn the login off: `ALTER ROLE jt_web NOLOGIN;`. Leave `jt_site` and `jt_student` where they are. The
   site needs `jt_student` whichever login it uses.

### Restoring a backup

A dump names these roles but does not contain them. `docs/operations.md` has the steps.

## Other verified limitations

- Redis-backed rate limits are shared only when both Upstash REST secrets are configured. Outside Vercel production, the fallback is process-local memory; that is not distributed protection.
- Health checks report cache connectivity separately and do not claim that a configured auth provider has been end-to-end authenticated.
- Database backup validation checks the custom-format archive and the CI restore workflow tests restoreability in a disposable PostgreSQL instance. This is not a substitute for Neon PITR or an independently stored off-site copy.
- Provider-managed authentication remains the source of truth. Password hashing and MFA must be configured with the auth provider; do not add a second password store to the application.

## Release safety

Database role changes, production migrations, connection-string rotation, and production deployment promotion are release operations. Keep them separate from preview builds and run them only with an approved rollback plan.
