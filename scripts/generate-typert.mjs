import { findWorkspaceRoot, WorkspaceTypertGenerator, writeWorkspaceArtifacts } from '@deepseek-ai/dsh-typert-generator'

const root = findWorkspaceRoot(process.cwd())
const generator = new WorkspaceTypertGenerator(root, { checkDiagnostics: false, rejectBuildOutputs: true })
const artifacts = generator.generate(undefined, ['host'])
writeWorkspaceArtifacts(root, artifacts)
console.log(`generate-typert: wrote ${String(artifacts.length)} artifact(s)`)
