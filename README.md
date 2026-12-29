# NEXORA AI Studio

A starter AI image + video generation web app with:
- Premium dark responsive frontend
- Node.js + Express backend
- SQLite database
- Signup, login and logout
- Password hashing with bcrypt
- HTTP-only session cookie stored as a hashed token
- OpenAI image generation
- fal.ai queued video generation
- Per-user generation history and gallery

## Requirements

- Node.js 20 or newer
- OpenAI API key for image generation
- fal.ai API key and available credits for video generation

API usage is billed by the providers. This project does not include free generation credits.

## Setup in VS Code (Windows)

1. Extract `NEXORA-AI-Studio.zip`.
2. Open the extracted `NEXORA-AI-Studio` folder in VS Code.
3. Open Terminal -> New Terminal.
4. Check Node:
   ```powershell
   node -v
   npm -v
   ```
5. Install packages:
   ```powershell
   npm install
   ```
6. Copy `.env.example` and rename the copy to `.env`.
7. Open `.env` and set:
   ```env
   PORT=3000
   NODE_ENV=development
   SESSION_SECRET=put-a-long-random-secret-here
   OPENAI_API_KEY=your_openai_key
   FAL_KEY=your_fal_key
   FAL_VIDEO_MODEL=minimax/h3-max/text-to-video
   ```
8. Start:
   ```powershell
   npm run dev
   ```
   or:
   ```powershell
   npm start
   ```
9. Open http://localhost:3000

Do not use VS Code Live Server. Run the Node server and open localhost:3000.

## API keys

- OpenAI: https://platform.openai.com/api-keys
- fal.ai: https://fal.ai/dashboard/keys

Keep both keys in `.env` only. Never paste them into `public/script.js`, HTML, screenshots, GitHub, or chat.

## Image generation

Uses OpenAI Images API with `gpt-image-2.5-flare`. Model availability and organization verification may vary by account. If you see an API error, check the current OpenAI image generation docs and your account's model access.

## Video generation

Uses fal queue via `@fal-ai/client` and the model endpoint:
`minimax/h3-max/text-to-video`

The video endpoint has model-specific input validation, pricing, and duration/ratio constraints. If the provider reports an input validation error, check the endpoint's current API schema and update the duration/aspect ratio options accordingly. Jobs are submitted to the queue and polled from the server.

## Database

SQLite is created automatically at `data/nexora.sqlite`. User passwords are hashed. Each user's gallery query is restricted to that user.

## Important production checklist

This is a local development starter, not a fully audited production SaaS. Before public deployment:
- Use HTTPS and set `NODE_ENV=production`.
- Set a strong random `SESSION_SECRET` (32+ characters).
- Add CSRF protection and stricter origin policy.
- Add email verification, password reset, abuse reporting and content moderation.
- Add per-user quotas, payment handling, provider spend limits and stronger rate limiting.
- Use durable object storage for generated media rather than local disk.
- Add webhook signature verification or robust background job reconciliation for video jobs.
- Configure database backups and monitoring.
- Review provider terms, model permissions, and privacy obligations.

## Troubleshooting

- `better-sqlite3` install error: install a current Node.js LTS and Windows C++ Build Tools if npm requests native compilation.
- `401` on generation: check that you're signed in.
- `OPENAI_API_KEY` missing: add it to `.env`, save, restart server.
- `FAL_KEY` missing: add it to `.env`, save, restart server.
- `429`: provider rate limit or account quota/credits.
- Port in use: change `PORT=3001` in `.env` and open http://localhost:3001.

## Useful docs

- OpenAI image generation: https://developers.openai.com/api/docs/guides/image-generation
- fal inference API: https://fal.ai/docs/api-reference/inference-api
- fal video generation guide: https://fal.ai/learn/tools/how-to-generate-ai-videos-with-an-api
