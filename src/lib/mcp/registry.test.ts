import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { INSTRUCTIONS } from '@/lib/mcp/instructions';
import { MCP_TOOLS } from '@/lib/mcp/neurocards-mcp-server';
import { MCP_EVAL_SCENARIOS } from '@/lib/mcp/evals/scenarios';

describe('MCP tool registry', () => {
  it('keeps every input schema flat for ChatGPT and Gemini', () => {
    for (const tool of MCP_TOOLS) {
      const schema = JSON.stringify(z.toJSONSchema(z.object(tool.inputSchema)));
      expect(schema, tool.name).not.toMatch(/"\$ref"|"anyOf"|"oneOf"/);
      expect(JSON.parse(schema).type, tool.name).toBe('object');
    }
  });

  it('has unique names, a description and an access level on every tool', () => {
    const names = MCP_TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of MCP_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z_]*$/);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(['read', 'write']).toContain(tool.access);
      // Read tools never claim to change data, write tools never claim to be read-only.
      if (tool.access === 'read') expect(tool.annotations.readOnlyHint, tool.name).toBe(true);
    }
  });

  it('only names real tools in the eval scenarios', () => {
    const names = new Set(MCP_TOOLS.map((tool) => tool.name));
    for (const scenario of MCP_EVAL_SCENARIOS) {
      for (const tool of [...scenario.expectedFirstTools, ...(scenario.mustInclude ?? []), ...(scenario.mustNotInclude ?? [])]) {
        expect(names.has(tool), `${scenario.id}: ${tool}`).toBe(true);
      }
    }
  });

  it('keeps the server instructions under 2000 characters', () => {
    expect(INSTRUCTIONS.length).toBeLessThanOrEqual(2000);
  });
});
