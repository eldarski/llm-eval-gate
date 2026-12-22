// A stand-in for a real model, so the example and the tests need no API key. Like a real model it is a bit random,
// and it follows its prompt: without the refund rule, it often calls a refund request with a bug in it a "bug".
import { text } from 'node:stream/consumers';

const { prompt, vars } = JSON.parse(await text(process.stdin));
const ticket = vars.ticket.toLowerCase();
const refund = ticket.includes('refund');
const broken = /crash|error|broken/.test(ticket);

let category = 'other';
if (/invoice|charged/.test(ticket) || refund) category = 'billing';
else if (/password|log in|email address/.test(ticket)) category = 'account';
else if (broken) category = 'bug';

if (refund && broken && !prompt.includes('refund is always billing') && Math.random() < 0.8) category = 'bug';
else if (Math.random() < 0.04) category = 'other';

console.log(
  JSON.stringify({
    text: category,
    latency_ms: 400 + 300 * -Math.log(1 - Math.random()),
    input_tokens: Math.ceil(prompt.length / 4),
    output_tokens: 3,
  }),
);
