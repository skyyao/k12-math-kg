import { createAppServer } from './server.mjs';

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '0.0.0.0';

const app = createAppServer();

app.server.listen(PORT, HOST, () => {
  console.log(`k12.kai.sarl MVP listening on http://${HOST}:${PORT}`);
  console.log(
    `Loaded KG: ${app.kg.conceptsByGuid.size} concepts | ${app.kg.misconceptionsById.size} misconceptions | ${app.kg.tracks.length} tracks | ${app.kg.items.length} Eedi diagnostic probes`
  );
  console.log(
    `Gemini Socratic Tutor: ${process.env.GEMINI_API_KEY ? 'ENABLED (Gemini API)' : 'Deterministic KG-grounded Socratic fallback (set GEMINI_API_KEY to enable Gemini API)'}`
  );
});

process.on('SIGINT', async () => {
  await app.close();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await app.close();
  process.exit(0);
});
