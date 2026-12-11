const iterations = 100_000
const start = performance.now()
let sum = 0
for (let index = 0; index < iterations; index += 1) sum += index
const ms = performance.now() - start
console.log(JSON.stringify({ name: 'sum-loop', iterations, ms, sum }))
