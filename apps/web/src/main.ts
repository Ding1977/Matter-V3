import { renderDemo } from './demo.ts'

const app = document.querySelector<HTMLDivElement>('#app')
if (app !== null) {
  renderDemo(app)
}
