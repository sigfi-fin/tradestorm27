# Deployment guide

This puts Trade Storm online on the free plans of Supabase (database) and Vercel (website). Both let you sign up with GitHub. Allow about 20 minutes.

## How the SIGFi site was set up

The live site uses a shorter route than the steps below. In Vercel, the `tradestorm27` project has a free Supabase database (`tradestorm27-db`, Mumbai) added from its **Storage** tab and connected to Production only. Vercel fills in `POSTGRES_URL` by itself, so there is no `DATABASE_URL` to copy. Only `ADMIN_PASSWORD` is typed by hand; the organiser username is `sigfi` unless `ADMIN_USERNAME` is set. Open the database from the same **Storage** tab. Use the steps below only to set up another copy by hand.

## 1. Create the database (Supabase)

1. Sign in at [supabase.com](https://supabase.com) and create a new project. Choose the **Mumbai** region and save the database password it gives you. A password with only letters and digits avoids trouble in step 3.
2. When the project is ready, press **Connect** at the top of the dashboard.
3. Copy the URI under **Transaction pooler** (port 6543). Replace the password placeholder with your database password. It looks like `postgresql://postgres.abcd:PASSWORD@....pooler.supabase.com:6543/postgres`.

The app creates its own tables on first use. It also turns on row-level security with no public access, so nothing is readable through Supabase's own web API.

## 2. Create the website (Vercel)

1. Sign in at [vercel.com](https://vercel.com) with the GitHub account that owns this repository, on the **Hobby** plan.
2. Choose **Add New, Project** and import `tradestorm27`. Leave the build settings alone; `vercel.json` sets them.
3. Before deploying, add these **Environment Variables**:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | The connection string from step 1 |
| `ADMIN_USERNAME` | Your organiser username, for example `sigfi` |
| `ADMIN_PASSWORD` | A strong password, at least 10 characters |

4. Press **Deploy**. Open the address Vercel shows and sign in.
5. Open the address in a private window too. If it asks for a Vercel login, turn off **Deployment Protection** in the project's settings, or share only the production address.

Never put these values in the repository. After your first sign-in you can add other organisers and change your password under **Organisers**.

## Before the event

- **Wake the database.** Supabase pauses a free project after about a week without use. Open the site the day before and an hour before. If it says the database is not reachable, press Restore in the Supabase dashboard.
- **Take backups.** Supabase's free plan keeps none. Use Exports, Download backup before the event and after each trading day.
- **Rehearse** once in a sandbox on the real address, with the real number of laptops.
- **Don't push code on event day.** Every push to `main` redeploys the site.

## Free-plan limits

Vercel's Hobby plan includes 1,000,000 function calls and 4 CPU hours a month. An open screen makes about 1,800 calls an hour, so 45 laptops for two hours use about 160,000. Keep long rehearsals to a few a month and close unused tabs. The Hobby plan is for personal, non-commercial use, so check Vercel's terms if the event charges fees or has paying sponsors.

## Recovery

- **Lost organiser password:** set a new `ADMIN_USERNAME` and `ADMIN_PASSWORD` in Vercel and redeploy. That adds a new organiser account.
- **Lost database:** create a new Supabase project, then on a laptop with this repository run `npm install` and `DATABASE_URL="..." npm run restore -- trade-storm-backup.json.gz`. Put the new address in Vercel and redeploy. A running competition comes back paused.
- **Everything is down during the event:** run the site on a laptop (see the README) with the latest backup restored, and let teams connect over the same network at `http://<laptop address>:3000`.
- **Nobody could reach the site for two minutes:** the clock freezes where it stopped and waits for you to press Resume.

## Optional settings

- `DATABASE_CA_CERT`: the database's certificate, downloadable from Supabase's database settings. With it the app also verifies the server's identity; connections are encrypted either way.
- `DB_POOL`: database connections per server instance, 4 by default.
