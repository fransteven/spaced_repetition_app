import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { appOrigin } from "@/lib/app-origin"
import { auth } from "@/lib/auth"
import { listSkills } from "@/lib/services/skill-service"
import { SkillsManager } from "@/components/settings/skills-manager"
import { AiAssistantsManager } from "@/components/settings/ai-assistants-manager"
import { listApiTokens } from "@/lib/services/api-token-service"
import { listRecentActivity } from "@/lib/services/mcp-activity-service"
import { listConnectedApps } from "@/lib/services/oauth-service"
import { PageHeader, PageSection } from "@/components/layout/page-header"

export const metadata: Metadata = {
  title: "Settings — NeuroCards",
  description: "Manage AI examiner skills and connect AI assistants",
}

export default async function SettingsPage(): Promise<React.JSX.Element> {
  const session = await auth()
  if (!session?.user?.id) redirect("/login")

  const [skills, tokens, activity, connectedApps] = await Promise.all([
    listSkills(session.user.id),
    listApiTokens(session.user.id),
    listRecentActivity(session.user.id, 30),
    listConnectedApps(session.user.id),
  ])
  const mcpUrl = `${await appOrigin()}/api/mcp`

  return (
    <>
      <PageHeader>
        <h1 className="mb-2 text-display-sm sm:text-display-md text-on-surface">Settings</h1>
        <p className="max-w-lg text-body-lg text-on-surface-variant">
          Manage the skills the AI examiner draws on and connect Claude, ChatGPT or Gemini.
        </p>
      </PageHeader>

      <PageSection>
        <div className="max-w-4xl space-y-10 sm:space-y-12">
          <SkillsManager initialSkills={skills} />
          <AiAssistantsManager initialTokens={tokens} activity={activity} connectedApps={connectedApps} mcpUrl={mcpUrl} />
        </div>
      </PageSection>
    </>
  )
}
