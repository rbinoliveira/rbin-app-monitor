#!/usr/bin/env node

// Gerado por `rbin-app-monitor configure`.
//
// Roda o Cypress pela Module API: o reporter padrão (spec) escreve direto no
// log do workflow, teste a teste, e os números lidos pelo RBIN App Monitor
// (cypress/reports/output.json) saem do objeto de resultado.

import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import cypress from 'cypress'

const reportDir = 'cypress/reports'
const rawReportPath = join(reportDir, 'output.raw.json')
const outputPath = join(reportDir, 'output.json')
const baseUrl = process.env.CYPRESS_BASE_URL?.trim()
const emptyTotals = {
  tests: 0,
  passes: 0,
  failures: 0,
  pending: 0,
  duration: 0,
}

function buildReport(totals, error) {
  const report = {
    totalTests: totals.tests,
    total: totals.tests,
    passes: totals.passes,
    passed: totals.passes,
    failures: totals.failures,
    failed: totals.failures,
    skipped: totals.pending,
    duration: totals.duration,
    stats: { ...totals },
  }

  if (error) {
    report.error = error
  }

  return report
}

// O resultado da Module API traz `config`, com o env inteiro (segredos
// inclusos). O raw publicado como artifact leva só o que ajuda a depurar.
function pickRawResults(results) {
  return {
    status: results.status,
    startedTestsAt: results.startedTestsAt,
    endedTestsAt: results.endedTestsAt,
    totalTests: results.totalTests,
    totalPassed: results.totalPassed,
    totalFailed: results.totalFailed,
    totalPending: results.totalPending,
    totalSkipped: results.totalSkipped,
    totalDuration: results.totalDuration,
    runs: (results.runs ?? []).map((run) => ({
      spec: run.spec.relative,
      stats: run.stats,
      error: run.error,
      tests: (run.tests ?? []).map((test) => ({
        title: test.title,
        state: test.state,
        duration: test.duration,
        displayError: test.displayError,
      })),
    })),
  }
}

function writeReport(report, raw) {
  writeFileSync(rawReportPath, `${JSON.stringify(raw ?? null, null, 2)}\n`)
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`)

  console.log('RBIN App Monitor Cypress result:')
  console.log(JSON.stringify(report, null, 2))
}

function failWithoutResults(message) {
  console.error(message)
  writeReport(buildReport(emptyTotals, message), { error: message })
  process.exit(1)
}

// Workflow commands do GitHub exigem escapar %, CR e LF na mensagem, e também
// `:` e `,` nas propriedades (file=, title=).
function escapeCommandData(value) {
  return String(value)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
}

function escapeCommandProperty(value) {
  return escapeCommandData(value).replace(/:/g, '%3A').replace(/,/g, '%2C')
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function formatSeconds(ms) {
  return `${((ms ?? 0) / 1000).toFixed(1)}s`
}

function listFailedTests(results) {
  return results.runs.flatMap((run) =>
    (run.tests ?? [])
      .filter((test) => test.state === 'failed')
      .map((test) => ({
        spec: run.spec.relative,
        title: test.title.join(' › '),
        error: test.displayError ?? run.error ?? 'Test failed',
      })),
  )
}

function annotateFailures(failedTests) {
  if (!process.env.GITHUB_ACTIONS) return

  failedTests.forEach(({ spec, title, error }) => {
    console.log(
      `::error file=${escapeCommandProperty(spec)},title=${escapeCommandProperty(title)}::${escapeCommandData(error)}`,
    )
  })
}

function writeStepSummary(results, failedTests) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return

  const icon = results.totalFailed > 0 ? '❌' : '✅'
  const lines = [
    `### ${icon} Cypress — ${results.totalPassed}/${results.totalTests} passaram`,
    '',
    ...(baseUrl ? [`Base URL: ${baseUrl}`, ''] : []),
    '| Spec | Testes | Passaram | Falharam | Pulados | Duração |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...results.runs.map(
      (run) =>
        `| \`${run.spec.relative}\` | ${run.stats.tests} | ${run.stats.passes} | ${run.stats.failures} | ${run.stats.pending + run.stats.skipped} | ${formatSeconds(run.stats.duration)} |`,
    ),
  ]

  if (failedTests.length > 0) {
    lines.push('', '#### Falhas', '')

    failedTests.forEach(({ spec, title, error }) => {
      lines.push(
        `<details><summary><code>${escapeHtml(spec)}</code> — ${escapeHtml(title)}</summary>`,
        '',
        '```',
        error,
        '```',
        '',
        '</details>',
      )
    })
  }

  appendFileSync(summaryPath, `${lines.join('\n')}\n`)
}

rmSync(reportDir, { force: true, recursive: true })
mkdirSync(reportDir, { recursive: true })

console.log(`Running Cypress${baseUrl ? ` against ${baseUrl}` : ''}`)

let results

try {
  results = await cypress.run({
    testingType: 'e2e',
    ...(baseUrl ? { config: { baseUrl } } : {}),
  })
} catch (error) {
  failWithoutResults(error instanceof Error ? error.message : String(error))
}

if (results.status === 'failed') {
  failWithoutResults(`Cypress could not run: ${results.message}`)
}

const failedTests = listFailedTests(results)

writeReport(
  buildReport({
    tests: results.totalTests,
    passes: results.totalPassed,
    failures: results.totalFailed,
    pending: results.totalPending + results.totalSkipped,
    duration: results.totalDuration,
  }),
  pickRawResults(results),
)
annotateFailures(failedTests)
writeStepSummary(results, failedTests)

process.exit(results.totalFailed > 0 ? 1 : 0)
