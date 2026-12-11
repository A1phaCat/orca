import { describe, expect, it } from 'vitest'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import { ProjectSecretResolver } from '../credentials/project-secrets/project-secret-resolver'
import type {
  ProjectRuntimeContextStore,
  ResolveProjectRuntimeContextArgs
} from '../runtime/project-context/project-runtime-context-resolver'
import { resolveBotProjectRuntimeEnv, resolveBotSessionEnv } from './bot-project-runtime-env'

const sampleProject: Project = {
  id: 'proj_bot',
  displayName: 'Bot Project',
  badgeColor: '#3b82f6',
  sourceRepoIds: ['repo-api'],
  members: [
    { id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-api' },
    { id: 'm2', displayName: 'docs', kind: 'git', repoId: 'repo-docs' }
  ],
  config: {
    envVars: { APP_ENV: 'staging' },
    secretDeclarations: [
      { name: 'API_KEY', required: true },
      { name: 'UNBOUND_SECRET', required: true }
    ]
  },
  createdAt: 1,
  updatedAt: 1
}

function makeStore(): ProjectRuntimeContextStore {
  const setup: ProjectHostSetup = {
    id: 'setup-1',
    projectId: 'proj_bot',
    repoId: 'repo-api',
    hostId: 'local',
    displayName: 'api',
    path: '/tmp/api',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
  return {
    getRepo: () => undefined,
    getProjects: () => [sampleProject],
    getProjectHostSetups: () => [setup]
  }
}

function makeSecretResolver(): NonNullable<ResolveProjectRuntimeContextArgs['resolveSecrets']> {
  const resolver = new ProjectSecretResolver({
    readHostVaultSecret: async () => 'secret-api-value'
  })
  return (args) =>
    resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      stage: args.stage,
      bindings: [
        {
          projectId: 'proj_bot',
          hostId: 'local',
          name: 'API_KEY',
          value: { kind: 'host-vault', sealedRef: 'api' },
          updatedAt: 1
        }
      ]
    })
}

describe('bot session Codex account routing', () => {
  const bot = { id: 'bot-1', chatSessionId: 'owner-home' }
  const location: AgentSessionExecutionLocation = {
    executionHostId: 'local',
    workspaceId: 'bot-workspace',
    workspaceKind: 'folder',
    wslDistro: null
  }
  const record = { sessionId: bot.chatSessionId, provider: 'claude', location }
  const codexHome = '/managed/codex/home'

  it('adds the managed path to the owner Home without dropping project env', async () => {
    await expect(resolveBotSessionEnv(bot, undefined, record, () => codexHome)).resolves.toEqual({
      CODEX_HOME: codexHome
    })
    await expect(
      resolveBotSessionEnv(
        { ...bot, projectId: sampleProject.id },
        makeStore(),
        record,
        () => codexHome
      )
    ).resolves.toEqual({ APP_ENV: 'staging', CODEX_HOME: codexHome })
    await expect(resolveBotSessionEnv(bot, undefined, record, () => null)).resolves.toEqual({})
  })

  it('preserves a project-scoped Codex home', async () => {
    const project = {
      ...sampleProject,
      config: { envVars: { CODEX_HOME: '/project/codex/home' } }
    }
    const store = { ...makeStore(), getProjects: () => [project] }
    await expect(
      resolveBotSessionEnv({ ...bot, projectId: project.id }, store, record, () => codexHome)
    ).resolves.toEqual({ CODEX_HOME: '/project/codex/home' })
  })

  it('keeps the project environment when the managed home is unavailable', async () => {
    await expect(
      resolveBotSessionEnv({ ...bot, projectId: sampleProject.id }, makeStore(), record, () => {
        throw new Error('Managed home is unavailable')
      })
    ).resolves.toEqual({ APP_ENV: 'staging' })
  })

  it.each([
    { ...record, sessionId: 'another-bot-chat' },
    { ...record, provider: 'codex' },
    { ...record, location: { ...location, wslDistro: 'Ubuntu' } },
    { ...record, location: { ...location, executionHostId: 'ssh:server' as const } }
  ])('keeps the managed account out of $sessionId / $provider / $location', async (session) => {
    await expect(resolveBotSessionEnv(bot, undefined, session, () => codexHome)).resolves.toEqual(
      {}
    )
  })
})

describe('resolveBotProjectRuntimeEnv', () => {
  it('leaves standalone bots without projectId untouched', async () => {
    const res = await resolveBotProjectRuntimeEnv({
      bot: { id: 'bot-1', skillProjects: ['repo-local'] },
      store: makeStore(),
      isOwnerTurn: true,
      resolveSecrets: makeSecretResolver()
    })
    expect(res).toEqual({ env: {}, effectiveSkillRepoIds: ['repo-local'] })
  })

  it('injects granted secrets only on owner turns and fails closed when a granted secret is unbound', async () => {
    const store = makeStore()
    const resolveSecrets = makeSecretResolver()

    const ownerOk = await resolveBotProjectRuntimeEnv({
      bot: {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY'],
        skillProjects: ['repo-extra']
      },
      store,
      isOwnerTurn: true,
      resolveSecrets
    })
    expect(ownerOk.env).toEqual({ APP_ENV: 'staging', API_KEY: 'secret-api-value' })
    expect(ownerOk.effectiveSkillRepoIds).toEqual(['repo-api', 'repo-docs', 'repo-extra'])

    const nonOwner = await resolveBotProjectRuntimeEnv({
      bot: {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY', 'UNBOUND_SECRET']
      },
      store,
      isOwnerTurn: false,
      resolveSecrets
    })
    expect(nonOwner.env).toEqual({ APP_ENV: 'staging' })

    await expect(
      resolveBotProjectRuntimeEnv({
        bot: {
          id: 'bot-2',
          projectId: 'proj_bot',
          projectSecretGrants: ['UNBOUND_SECRET']
        },
        store,
        isOwnerTurn: true,
        resolveSecrets
      })
    ).rejects.toThrow(/UNBOUND_SECRET/)
  })
})
