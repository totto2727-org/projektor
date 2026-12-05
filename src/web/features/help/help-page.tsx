import type { CSSProperties, JSX } from 'react'

const sections = [
  ['Project', 'A named body of work (e.g. “Website Redesign”). Every issue lives inside a project.'],
  [
    'Issue',
    'A single piece of work — a bug to fix, a feature to build, a task to do. The basic unit everything else is organised around.',
  ],
  [
    'Status',
    'Where an issue is in its life: Backlog (not started) → Todo (ready to start) → In Progress (being worked on) → In Review (done, being checked) → Done.',
  ],
  ['Sprint', 'A fixed time window (often 1–2 weeks) used to plan and track a batch of issues together.'],
  ['Epic', 'A large body of work broken down into several smaller, related issues.'],
  ['Priority', 'How urgent an issue is: Urgent, High, Medium, Low, or None.'],
  ['Groups', 'Teams of members that share the same project access permissions.'],
  ['Tokens', 'API keys that let external tools or AI agents act on your behalf.'],
  [
    'Comments',
    'Discussion and updates attached to an issue — including the completion report an agent or teammate leaves when their work is ready to check.',
  ],
] as const

const styles = {
  page: { maxWidth: '42rem' },
  header: { marginBottom: '1.5rem' },
  title: {
    margin: '0 0 0.5rem',
    fontSize: '1.5rem',
    fontWeight: 700,
    color: 'var(--text)',
  },
  introduction: { margin: 0, color: 'var(--text-muted)', fontSize: '0.9375rem' },
  concepts: { marginBottom: '2rem' },
  sectionTitle: { fontSize: '1.0625rem', margin: '0 0 0.75rem' },
  glossary: { margin: 0, display: 'grid', gap: '1rem' },
  term: { fontWeight: 600, color: 'var(--text-strong)' },
  definition: {
    margin: '0.25rem 0 0',
    color: 'var(--text)',
    fontSize: '0.9375rem',
    lineHeight: 1.5,
  },
  workflow: {
    margin: 0,
    paddingLeft: '1.25rem',
    color: 'var(--text)',
    fontSize: '0.9375rem',
    lineHeight: 1.7,
  },
} satisfies Record<string, CSSProperties>

const renderHelpKeyConcepts = (): JSX.Element => (
  <dl style={styles.glossary}>
    {sections.map(([term, body]) => (
      <div key={term}>
        <dt style={styles.term}>{term}</dt>
        <dd style={styles.definition}>{body}</dd>
      </div>
    ))}
  </dl>
)

const renderHelpWorkflow = (): JSX.Element => (
  <ol style={styles.workflow}>
    <li>Someone creates an issue describing work to do.</li>
    <li>Issues are triaged and moved out of the Backlog once they&apos;re ready to start.</li>
    <li>Someone — or an AI agent — picks it up and works on it (In Progress).</li>
    <li>When the work&apos;s done, it moves to In Review for a check.</li>
    <li>Once accepted, it&apos;s marked Done.</li>
  </ol>
)

/**
 * The original help route is intentionally static, so it is fully meaningful in SSR HTML.
 *
 * @returns {ReturnType<typeof HelpPage>} The static getting-started glossary and its introductory text.
 */
export const HelpPage = (): JSX.Element => (
  <div className='page-container' style={styles.page}>
    <header style={styles.header}>
      <h1 style={styles.title}>Getting started</h1>
      <p style={styles.introduction}>
        A quick reference for the terms used around Projektor — useful if you&apos;re new to this kind of team-planning
        tool.
      </p>
    </header>
    <section style={styles.concepts}>
      <h2 style={styles.sectionTitle}>Key concepts</h2>
      {renderHelpKeyConcepts()}
    </section>
    <section>
      <h2 style={styles.sectionTitle}>Typical workflow</h2>
      {renderHelpWorkflow()}
    </section>
  </div>
)
