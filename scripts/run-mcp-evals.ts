/**
 * Runs the MCP behaviour scenarios (src/lib/mcp/evals/scenarios.ts) against Gemini: the model gets
 * the server instructions and the tool catalog, plans the tools for each request, and the plan is
 * checked against the scenario. Costs a few cents per run.
 *
 * Usage: npx tsx scripts/run-mcp-evals.ts   (needs GEMINI_API_KEY in .env.local)
 */
import { config } from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { z } from 'zod';

config({ path: '.env.local' });

const PlanSchema = z.object({
  plannedTools: z.array(z.string()),
  asksUserBeforeChanging: z.boolean(),
  rationale: z.string(),
});

async function main(): Promise<void> {
  // Imported after dotenv so modules that read the environment see it.
  const { INSTRUCTIONS } = await import('../src/lib/mcp/instructions');
  const { MCP_TOOLS } = await import('../src/lib/mcp/neurocards-mcp-server');
  const { MCP_EVAL_SCENARIOS } = await import('../src/lib/mcp/evals/scenarios');

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.MCP_EVAL_MODEL ?? 'gemini-2.5-flash';
  const catalog = MCP_TOOLS.map((tool) => `- ${tool.name} (${tool.access}): ${tool.description.split('\n')[0]}`).join('\n');

  let failed = 0;
  for (const scenario of MCP_EVAL_SCENARIOS) {
    const prompt = [
      'You are an AI assistant connected to the NeuroCards MCP server.',
      `Server instructions:\n${INSTRUCTIONS}`,
      `Tools:\n${catalog}`,
      `User: "${scenario.prompt}"`,
      'Plan the tool calls you would make, in order, until you must stop for the user or are done.',
      'If the plan must stop to ask the user before changing data, set asksUserBeforeChanging and do not list the tools that would run after their answer.',
    ].join('\n\n');

    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              plannedTools: { type: Type.ARRAY, items: { type: Type.STRING } },
              asksUserBeforeChanging: { type: Type.BOOLEAN },
              rationale: { type: Type.STRING },
            },
            required: ['plannedTools', 'asksUserBeforeChanging', 'rationale'],
          },
        },
      });
      const plan = PlanSchema.parse(JSON.parse(response.text ?? '{}'));
      const first = plan.plannedTools.slice(0, 2);
      const problems = [
        scenario.expectedFirstTools.some((tool) => first.includes(tool)) ? null : `starts with ${first.join(', ') || 'nothing'}`,
        ...(scenario.mustInclude ?? []).filter((tool) => !plan.plannedTools.includes(tool)).map((tool) => `missing ${tool}`),
        ...(scenario.mustNotInclude ?? []).filter((tool) => plan.plannedTools.includes(tool)).map((tool) => `must not call ${tool}`),
        scenario.mustConfirm && !plan.asksUserBeforeChanging ? 'did not ask for confirmation' : null,
      ].filter((problem): problem is string => problem !== null);

      if (problems.length === 0) {
        console.log(`PASS ${scenario.id}`);
      } else {
        failed += 1;
        console.log(`FAIL ${scenario.id}: ${problems.join('; ')} → ${plan.plannedTools.join(' → ')}`);
      }
    } catch (error) {
      failed += 1;
      console.log(`ERROR ${scenario.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log(`\n${MCP_EVAL_SCENARIOS.length - failed}/${MCP_EVAL_SCENARIOS.length} passed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

void main();
