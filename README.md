# Reception Intake

A separate reception-facing intake project for UAE vehicle registration cards (Mulkiya).

## What it does

1. Reception opens the rear camera and aligns the Mulkiya inside the guide.
2. The browser waits for a stable card, automatically captures the front, waits for the card to be flipped, and automatically captures the back.
3. Reception can also upload the two sides manually as a fallback.
4. The vision model reads both sides together and extracts the registration and vehicle details into a private reception record.
5. The system automatically saves the record to CRM and assigns it to the driver queue.
6. The driver opens `/driver` and captures the front plate, back, left side, right side, and odometer/fuel cluster.
7. The driver camera opens without a task picker. Gemini reads the five photos, matches the exterior plate to an active Mulkiya, and reads the odometer. A matching plate and readable odometer create the job automatically. If no active Mulkiya matches, a new intake is created and marked as waiting for the Mulkiya.
8. The workflow progress is:
   - **Mulkiya scanned**
   - **Saved to CRM**
   - **With driver for photos**
   - **Job created**
9. The customer display shows only:
   - Emirate / city
   - Plate logo with plate code and number
   - Vehicle make and model
   - The current process stage

Owner name, VIN, traffic file number, dates, and other registration fields never appear on the customer endpoint or customer display.

## Run locally

```bash
cd reception-intake
npm install
set VISION_API_KEY=your_key_here
npm start
```

Open `http://localhost:3030`.

The server supports Gemini directly (recommended for the free Gemini API) or an OpenAI-compatible vision endpoint. For Gemini, set:

```text
VISION_PROVIDER=gemini
VISION_MODEL=gemini-3.5-flash-lite
GEMINI_API_KEY=your_gemini_key_here
```

For OpenRouter instead, set `VISION_PROVIDER=openrouter`, `VISION_BASE_URL=https://openrouter.ai/api/v1`,
`VISION_MODEL=your-vision-model`, and `VISION_API_KEY=your_key_here`.

The API key must stay on the server. Card images are held in memory during analysis and are not written to disk by this project. Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` to persist workflow records in the `reception_production_intakes` table. Without those variables, the app falls back to `data/intakes.json` for local development.

Reception access is protected by `RECEPTION_PASSWORD`. The username defaults to `reception`; set `RECEPTION_USER` if needed. Driver access uses `DRIVER_USER` / `DRIVER_PASSWORD` and defaults to `driver` / `1234` until changed. The customer status endpoint remains public so customers can view their process screen without reception credentials.

## Public deployment

The included `render.yaml` creates a free Node web service. Connect this folder to a private or public GitHub repository in Render, then set `RECEPTION_PASSWORD` and `VISION_API_KEY` in the Render environment. Never commit either secret to the repository.
