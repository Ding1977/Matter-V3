import { add, isEven } from '../tests/src/math.ts'

console.log(JSON.stringify({ sum: add(2, 3), even: isEven(4) }))
