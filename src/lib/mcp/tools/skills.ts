import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { createSkill, listSkills } from '@/lib/services/skill-service';
import { CreateSkillSchema } from '@/lib/validations';

export const skillTools: AnyTool[] = [
  defineTool({
    name: 'list_exam_skills',
    title: 'List exam skills',
    description: 'Rubrics the NeuroCards AI examiner uses to grade spoken and written answers (built-in and the user\'s own).',
    access: 'read',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(_args, { actor }) {
      const skills = await listSkills(actor.userId);
      return {
        summary: skills.map((skill) => `- ${skill.name} (${skill.topic})${skill.isCustom ? '' : ' — built-in'}`).join('\n') || 'No skills.',
        data: { skills: skills.map((skill) => ({ id: skill.id, name: skill.name, topic: skill.topic, rubric: skill.rubric, custom: skill.isCustom })) },
      };
    },
  }),

  defineTool({
    name: 'create_exam_skill',
    title: 'Create exam skill',
    description: 'Add a grading rubric for the AI examiner, e.g. "Explain like a senior engineer: names trade-offs, gives an example".',
    access: 'write',
    inputSchema: {
      name: CreateSkillSchema.shape.name.describe('Short name'),
      topic: CreateSkillSchema.shape.topic.describe('What it applies to'),
      rubric: CreateSkillSchema.shape.rubric.describe('What a good answer must show'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler({ name, topic, rubric }, { actor, links }) {
      const skill = await createSkill(actor.userId, { name, topic, rubric });
      return { summary: `Added the exam skill "${skill.name}". See it in ${links.settings()}.`, data: { id: skill.id, name: skill.name, topic: skill.topic } };
    },
  }),
];
