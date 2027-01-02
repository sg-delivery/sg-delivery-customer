// Message Admin AI auto-reply: OpenAI-compatible chat completions, driven
// by LLM_API_KEY / LLM_BASE_URL / LLM_MODEL. When no LLM_API_KEY is set,
// auto-reply is OFF: the message is stored, the conversation is flagged
// needs_admin, and nothing is invented. Never invent or hardcode an API key.
const ACTION_WORDS = /\b(cancel|refund|reassign|change (my |the )?(driver|payout|bank|account|password|address|phone|email)|delete (my )?account|payout|withdraw|bank (details|account))\b/i;

function needsAdminFlag(body) {
  return ACTION_WORDS.test(String(body || ''));
}

function llmConfig() {
  return {
    apiKey: process.env.LLM_API_KEY || '',
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
  };
}

function orderSummary(orders) {
  return (orders || []).slice(0, 15).map((o, i) => {
    const num = o.sgNumber ? o.sgNumber : `#${i + 1}`;
    const fare = o.fare_cents != null ? `S$${(o.fare_cents / 100).toFixed(2)}` : (o.price != null ? `S$${Number(o.price).toFixed(2)}` : '');
    return `${num}: ${o.status || 'unknown'}, ${o.vehicle || ''} ${o.delivery_speed || ''}, ${o.pickup_address || ''} -> ${o.dropoff_address || ''}, ${fare}${o.driver_name ? `, driver ${o.driver_name}` : ''}${o.payment_method ? `, paid by ${o.payment_method}` : ''}`;
  }).join('\n');
}

async function getAiReply({ customer, orders, userMessage }) {
  const cfg = llmConfig();
  if (!cfg.apiKey) return null;
  const system = [
    'You are the SG Delivery assistant, answering a delivery customer in Singapore.',
    'Answer ONLY from the customer data below. Never invent an order, fare, driver, date or status that is not in the data.',
    'If the data does not answer the question, say you do not have that information and the admin will follow up.',
    'Never take actions: do not cancel, reassign, refund, change payouts, or change account details. For those requests, say the admin will follow up.',
    'Keep replies short, plain and helpful. Do not mention that you are an AI model; you are the SG Delivery assistant.',
    '',
    `Customer: ${customer.name || ''} (phone ${customer.phone || ''}, email ${customer.email || ''})`,
    'Recent orders (newest first):',
    orderSummary(orders) || '(no orders yet)',
  ].join('\n');
  // 12s cap: a stalled LLM must never hold a chat send hostage;
  // the caller posts one holding reply and flags the admin instead.
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userMessage },
      ],
      temperature: 0.2,
      max_tokens: 300,
    }),
  });
  if (!res.ok) {
    const err = new Error(`LLM request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return text ? String(text).trim() : null;
}

module.exports = { needsAdminFlag, llmConfig, getAiReply };
