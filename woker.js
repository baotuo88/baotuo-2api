/**
 * =============================================================================
 * Project: baotuo-2api (Cloudflare Worker - Tools Enabled, Image-as-Chat Bridge)
 * Version: 2.4.3
 * Date: 2025-12-09
 *
 * 变化（相对 2.4.2）：
 * - /v1/models：为 LobeChat 增强兼容，返回 metadata.capabilities 并支持 only/include_meta 查询参数；
 *   支持通过环境变量扩展模型 EXTRA_MODELS_CHAT / EXTRA_MODELS_IMAGE（逗号分隔）
 * - 全站项目名与浏览器表头改为 "baotuo-2api"
 * - 保留：工具调用两阶段、image-as-chat、路径别名、宽松 CORS 与稳定的 image headers
 * =============================================================================
 */

export default {
  async fetch(request, env, ctx) {
    try {
      if (request.method === 'OPTIONS') return handleCorsPreflight(request);

      const request_id = crypto.randomUUID();
      const context = buildContext(env, request_id);
      const url = new URL(request.url);
      const path = normalizePath(url.pathname);

      if (path === '/') return handleUI(request, context);

      if (path === '/v1/models') {
        if (!verifyAuth(request, context)) return unauthorized(context);
        return handleModelsRequest(request, context);
      }
      if (path === '/v1/chat/completions') {
        if (!verifyAuth(request, context)) return unauthorized(context);
        return handleChatCompletions(request, context);
      }
      if (path === '/v1/images/generations') {
        if (!verifyAuth(request, context)) return unauthorized(context);
        return handleImagesGenerations(request, context);
      }

      return notFound(`Path not found: ${url.pathname}`, context);
    } catch (e) {
      return internalError(e?.message || 'Internal error', { request_id: crypto.randomUUID() });
    }
  }
};

// ----------------------------- Configuration -------------------------------

const CONFIG = {
  PROJECT_NAME: 'baotuo-2api',   // ★ 改名
  PROJECT_VERSION: '2.4.3',

  CHAT_MODELS: [
    'xai/grok-4-fast',
    'xai/grok-4-fast-reasoning',
    'anthropic/claude-haiku-4-5',
    'openai/gpt-5',
    'openai/gpt-5-mini',
    'openai/gpt-4o',
    'openai/gpt-4o-mini',
    'google/gemini-2.5-flash',
    'deepseek/deepseek-reasoner',
    'deepseek/deepseek-chat',
    // 别名（向下兼容）
    'grok-4',
    'gpt-4o',
    'gpt-3.5-turbo'
  ],

  IMAGE_MODELS: [
    'fal-ai/flux-2',
    'fal-ai/flux-2-pro',
    'fal-ai/flux-2-lora-gallery/realism',
    'fal-ai/nano-banana',
    'fal-ai/nano-banana-pro',
    'fal-ai/stable-diffusion-v35-large',
    'fal-ai/recraft/v3/text-to-image',
    'imagineart/imagineart-1.5-preview/text-to-image',
    'fal-ai/bytedance/seedream/v4.5/text-to-image',
  ],

  MODEL_MAP: {
    // chat
    'xai/grok-4-fast': 'xai/grok-4-fast',
    'xai/grok-4-fast-reasoning': 'xai/grok-4-fast-reasoning',
    'anthropic/claude-haiku-4-5': 'anthropic/claude-haiku-4-5',
    'openai/gpt-5': 'openai/gpt-5',
    'openai/gpt-5-mini': 'openai/gpt-5-mini',
    'openai/gpt-4o': 'openai/gpt-4o',
    'openai/gpt-4o-mini': 'openai/gpt-4o-mini',
    'google/gemini-2.5-flash': 'google/gemini-2.5-flash',
    'deepseek/deepseek-reasoner': 'deepseek/deepseek-reasoner',
    'deepseek/deepseek-chat': 'deepseek/deepseek-chat',
    'grok-4': 'xai/grok-4-fast',
    'gpt-4o': 'openai/gpt-4o',
    'gpt-3.5-turbo': 'openai/gpt-3.5-turbo',
    // image
    'fal-ai/flux-2': 'fal-ai/flux-2',
    'fal-ai/flux-2-pro': 'fal-ai/flux-2-pro',
    'fal-ai/flux-2-lora-gallery/realism': 'fal-ai/flux-2-lora-gallery/realism',
    'fal-ai/nano-banana': 'fal-ai/nano-banana',
    'fal-ai/nano-banana-pro': 'fal-ai/nano-banana-pro',
    'fal-ai/stable-diffusion-v35-large': 'fal-ai/stable-diffusion-v35-large',
    'fal-ai/recraft/v3/text-to-image': 'fal-ai/recraft/v3/text-to-image',
    'imagineart/imagineart-1.5-preview/text-to-image': 'imagineart/imagineart-1.5-preview/text-to-image',
    'fal-ai/bytedance/seedream/v4.5/text-to-image': 'fal-ai/bytedance/seedream/v4.5/text-to-image',
  },

  DEFAULT_CHAT_MODEL: 'xai/grok-4-fast',
  DEFAULT_IMAGE_MODEL: 'fal-ai/flux-2',

  CORS_ALLOW_ORIGIN: '*',
};

// 路径别名：兼容不带 /v1 的路径
function normalizePath(p) {
  if (p === '/' || p === '') return '/';
  if (p.startsWith('/v1/')) return p;
  if (p === '/models') return '/v1/models';
  if (p === '/chat/completions') return '/v1/chat/completions';
  if (p === '/images/generations') return '/v1/images/generations';
  return p;
}

function buildContext(env, request_id) {
  const upstreamTimeout = parseInt(env.UPSTREAM_TIMEOUT_MS || '60000', 10);
  const fallbacks = (env.IMAGE_FALLBACK_MODELS || '')
    .split(',').map(s => s.trim()).filter(Boolean);

  // 允许补充额外模型（逗号分隔）
  const extraChat = (env.EXTRA_MODELS_CHAT || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const extraImg = (env.EXTRA_MODELS_IMAGE || '')
    .split(',').map(s => s.trim()).filter(Boolean);

  return {
    request_id,
    cors: corsHeaders(),
    master_key: env.API_MASTER_KEY,
    allow_no_auth: env.ALLOW_NO_AUTH === 'true',

    header_profile: (env.HEADER_PROFILE || 'chrome142').toLowerCase(),
    upstream: {
      chat_url: env.UPSTREAM_CHAT_URL || 'https://typli.ai/api/generators/chat',
      image_url: env.UPSTREAM_IMAGE_URL || 'https://typli.ai/api/generators/images',
      origin: env.UPSTREAM_ORIGIN || 'https://typli.ai',
      referer_chat: env.UPSTREAM_REFERER_CHAT || 'https://typli.ai/free-no-sign-up-chatgpt',
      referer_image: env.UPSTREAM_REFERER_IMAGE || 'https://typli.ai/ai-image-generator',
      timeout_ms: Number.isFinite(upstreamTimeout) ? upstreamTimeout : 60000,
    },
    image_fallbacks: fallbacks,
    extra_models: { chat: extraChat, image: extraImg }
  };
}

// ---------------------------- Auth & Responses -----------------------------

function verifyAuth(request, context) {
  if (context.allow_no_auth) return true;
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!context.master_key || context.master_key.length < 8) return false;
  return token === context.master_key;
}

function unauthorized(context) {
  return json({ error: { message: 'Unauthorized', type: 'invalid_request_error', code: 'unauthorized' } }, 401, context);
}
function notFound(message, context) {
  return json({ error: { message, type: 'invalid_request_error', code: 'not_found' } }, 404, context);
}
function internalError(message, extra = {}) {
  return new Response(JSON.stringify({ error: { message, type: 'api_error', code: 'internal_error', ...extra } }), {
    status: 500,
    headers: corsHeaders({ 'Content-Type': 'application/json' })
  });
}
function json(payload, status = 200, context) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: corsHeaders({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'x-request-id': context?.request_id || ''
    }),
  });
}

// CORS 常规头
function corsHeaders(headers = {}) {
  return {
    ...headers,
    'Access-Control-Allow-Origin': CONFIG.CORS_ALLOW_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept, Origin, Referer',
  };
}
// CORS 预检：动态回显自定义头
function handleCorsPreflight(request) {
  const reqHeaders = request.headers.get('Access-Control-Request-Headers') || 'Content-Type, Authorization';
  const reqMethod  = request.headers.get('Access-Control-Request-Method')  || 'GET, POST, OPTIONS';
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': CONFIG.CORS_ALLOW_ORIGIN,
      'Access-Control-Allow-Methods': reqMethod,
      'Access-Control-Allow-Headers': reqHeaders,
      'Access-Control-Max-Age': '86400'
    }
  });
}

// ------------------------------ /v1/models --------------------------------

function listAllModels(context) {
  const chat = [...CONFIG.CHAT_MODELS, ...context.extra_models.chat];
  const image = [...CONFIG.IMAGE_MODELS, ...context.extra_models.image];
  const make = (id, type) => ({
    id,
    object: 'model',
    created: Math.floor(Date.now() / 1000),
    owned_by: CONFIG.PROJECT_NAME, // ★ 改为 baotuo-2api
    alias_of: CONFIG.MODEL_MAP[id] || id,
    // 供 LobeChat 等客户端做能力识别
    metadata: {
      type, // 'chat' | 'image'
      capabilities: {
        chat: type === 'chat',
        image: type === 'image',
        tools: type === 'chat',   // 工具调用仅对聊天模型标 true
        vision: false
      }
    },
    permission: [] // 一些客户端会检查该字段是否存在
  });

  const arr = [
    ...chat.map(id => make(id, 'chat')),
    ...image.map(id => make(id, 'image')),
  ];

  // 去重（避免用户在 EXTRA_* 与内置重复）
  const seen = new Set();
  return arr.filter(m => (seen.has(m.id) ? false : (seen.add(m.id), true)));
}

function isLobeClient(req) {
  const ua = (req.headers.get('User-Agent') || '').toLowerCase();
  const client = (req.headers.get('x-client') || req.headers.get('x-app') || '').toLowerCase();
  return ua.includes('lobehub') || ua.includes('lobechat') || client.includes('lobehub') || client.includes('lobechat');
}

function handleModelsRequest(request, context) {
  const url = new URL(request.url);
  const only = (url.searchParams.get('only') || '').toLowerCase(); // chat | image
  const includeMeta =
    url.searchParams.get('include_meta') === '1' ||
    isLobeClient(request);

  let data = listAllModels(context);

  if (only === 'chat') data = data.filter(m => m.metadata?.type === 'chat');
  if (only === 'image') data = data.filter(m => m.metadata?.type === 'image');

  // LobeChat 某些版本喜欢 chat 模型优先
  data.sort((a, b) => {
    const ta = a.metadata?.type === 'chat' ? 0 : 1;
    const tb = b.metadata?.type === 'chat' ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  if (!includeMeta) {
    // 兼容严格按 OpenAI 结构解析的客户端（去掉 metadata/permission 这些非标字段）
    data = data.map(({ id, object, created, owned_by, alias_of }) => ({ id, object, created, owned_by, alias_of }));
  }

  return json({ object: 'list', data }, 200, context);
}

// -------------------------- Upstream helpers -------------------------------

function upstreamHeaders(context, type /* 'chat' | 'image' */) {
  const h = { 'content-type': 'application/json' };
  if (context.upstream.origin) h['origin'] = context.upstream.origin;
  if (type === 'image') {
    if (context.upstream.referer_image) h['referer'] = context.upstream.referer_image;
  } else {
    if (context.upstream.referer_chat) h['referer'] = context.upstream.referer_chat;
  }
  if (context.header_profile === 'chrome142' && type === 'image') {
    Object.assign(h, {
      'accept': '*/*',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
      'sec-ch-ua': '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
      'priority': 'u=1, i'
    });
  }
  return h;
}

function mapModel(model) {
  if (!model) return CONFIG.DEFAULT_CHAT_MODEL;
  return CONFIG.MODEL_MAP[model] || model;
}

function abortable(timeout_ms) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('timeout'), timeout_ms);
  return { signal: controller.signal, cancel: () => clearTimeout(timeout) };
}
function truncate(s, n) { if (!s) return s; return s.length > n ? s.slice(0, n) + '…' : s; }
async function safeText(res) { try { return await res.text(); } catch { return ''; } }
function randomId(len = 16) { const cs='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; let o=''; for(let i=0;i<len;i++) o+=cs[Math.floor(Math.random()*cs.length)]; return o; }
function serializeContent(c){ if(typeof c==='string') return c; if(Array.isArray(c)) return c.map(p=> typeof p?.text==='string'?p.text:'' ).join(''); try{return JSON.stringify(c)}catch{return String(c)} }
function escapeMd(s){ return String(s||'').replace(/\]/g,'\\]'); }

// -------------------- Tools prompt helpers / extractors --------------------

function buildToolsSystemPrompt(tools, tool_choice) {
  const parts = [];
  parts.push(
`You can call developer-provided tools to solve tasks.
When you decide to call a tool, OUTPUT EXACTLY one line per call:

<tool_call>{"id":"call_XXXX","name":"TOOL_NAME","arguments":{...}}</tool_call>

- No prose, no Markdown fences, no extra text.
- If multiple calls are needed, output multiple <tool_call> lines then STOP.
- After tool results are provided back as <tool_result>{"id":"call_XXXX","name":"TOOL_NAME","content":...}</tool_result>, continue.

TOOLS:`);
  const MAX = 4000;
  tools.forEach((t, i) => {
    if (t?.type !== 'function' || !t.function?.name) return;
    const name = t.function.name;
    const desc = t.function.description || '';
    let schema='{}'; try{ schema = JSON.stringify(t.function.parameters || {});}catch{}
    if (schema.length>MAX) schema = schema.slice(0,MAX)+'...';
    parts.push(`- ${i+1}. ${name}\n  Description: ${desc}\n  JSON schema: ${schema}`);
  });
  if (tool_choice === 'none') parts.push(`IMPORTANT: tool_choice is "none". Do NOT call any tool.`);
  else if (tool_choice && typeof tool_choice==='object' && tool_choice.type==='function' && tool_choice.function?.name)
    parts.push(`IMPORTANT: You MUST call the function "${tool_choice.function.name}" as the FIRST action.`);
  else parts.push(`tool_choice is "auto". Use tools only when helpful; otherwise answer directly.`);
  parts.push(`When NOT calling tools, answer normally without <tool_call> tags.`);
  return parts.join('\n');
}

function extractToolCallsFromText(text) {
  const out=[]; const re=/<tool_call>([\s\S]*?)<\/tool_call>/g; let m;
  while((m=re.exec(text))!==null){ const raw=(m[1]||'').trim(); try{
      const obj=JSON.parse(raw); const id=obj.id||`call_${randomId(8)}`; const name=obj.name; const args=(obj.arguments!==undefined)?obj.arguments:{};
      if(typeof name==='string') out.push({id,name,arguments:JSON.stringify(args)});
    }catch{} }
  return out;
}

function transformMessagesForUpstream(messages, withTools) {
  const out=[];
  if (withTools?.toolSystemPrompt) {
    out.push({ id:randomId(16), role:'system', parts:[{type:'text', text:withTools.toolSystemPrompt}]});
    out.push({ id:randomId(16), role:'system', parts:[{type:'text', text:`Tool result envelope: <tool_result>{"id":"call_XXXX","name":"TOOL_NAME","content": ... }</tool_result>`}]});
  }
  for (const m of messages) {
    if (!m || !m.role) continue;
    if (m.role === 'tool') {
      const content = (typeof m.content==='string')? m.content : JSON.stringify(m.content||'');
      const toolPayload = { id: m.tool_call_id || `call_${randomId(8)}`, name: m.name || 'unknown_tool', content };
      out.push({ id:randomId(16), role:'user', parts:[{type:'text', text:`<tool_result>${JSON.stringify(toolPayload)}</tool_result>` }]});
      continue;
    }
    const text = typeof m.content==='string' ? m.content : serializeContent(m.content);
    out.push({ id:randomId(16), role:m.role, parts:[{type:'text', text}]});
  }
  return out;
}

// ----------------------- /v1/chat/completions ------------------------------

async function handleChatCompletions(request, context) {
  let body; try { body = await request.json(); }
  catch { return json({ error:{ message:'Invalid JSON body', type:'invalid_request_error' }}, 400, context); }

  const modelInput = body.model || CONFIG.DEFAULT_CHAT_MODEL;
  const upstreamModel = mapModel(modelInput);
  const messages = Array.isArray(body.messages)? body.messages : null;
  if (!messages || messages.length===0) {
    return json({ error:{ message:'messages[] is required', type:'invalid_request_error', code:'invalid_body' }}, 400, context);
  }
  const session_id = (typeof body.session_id==='string' && body.session_id) ? body.session_id : crypto.randomUUID();
  const wantStream = !!body.stream;

  // --- 图片模型：image-as-chat 桥接 ---
  const isImage = CONFIG.IMAGE_MODELS.includes(modelInput) || CONFIG.IMAGE_MODELS.includes(upstreamModel);
  if (isImage) {
    const prompt = extractPromptFromMessages(messages).trim();
    if (!prompt) {
      return json({ error:{ message:'No prompt text found in user messages for image model', type:'invalid_request_error', code:'invalid_prompt' }}, 400, context);
    }
    const modelsToTry = [upstreamModel, ...context.image_fallbacks.map(mapModel)].filter((m,i,a)=>a.indexOf(m)===i);
    const tried=[];
    for (const m of modelsToTry) {
      const r = await tryTypliImage(prompt, m, context);
      tried.push({ model:m, ok:r.ok, status:r.status, code:r.code });
      if (r.ok) {
        const md = `![${escapeMd(prompt)}](${r.url})`;
        if (!wantStream) {
          return json({
            id:`chatcmpl-${context.request_id}`, object:'chat.completion', created:Math.floor(Date.now()/1000), model:modelInput,
            choices:[{ index:0, finish_reason:'stop', message:{ role:'assistant', content: md } }],
            usage:null, session_id, model_used:m, tried
          }, 200, context);
        }
        const { readable, writable } = new TransformStream();
        const w = writable.getWriter(); const enc = new TextEncoder();
        const write = (obj)=> w.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
        (async () => {
          try {
            await write(startChunk(context.request_id, modelInput));
            await write(deltaChunk(context.request_id, modelInput, md));
            await write(endChunk(context.request_id, modelInput, 'stop'));
            await w.write(enc.encode('data: [DONE]\n\n'));
          } finally { await w.close(); }
        })();
        return new Response(readable, {
          headers: corsHeaders({
            'Content-Type':'text/event-stream','Cache-Control':'no-cache',
            'x-request-id': context.request_id, 'x-session-id': session_id, 'x-bridged-image':'1', 'x-image-model-used': m
          }),
        });
      }
      if (!isCreditsError(r)) {
        return json({ error:{ message:r.message || `Upstream error (${r.status})`, type:'api_error', code:r.code || 'upstream_error' }, tried }, 502, context);
      }
    }
    return json({ error:{ message:'All candidate image models failed (credits or refused).', type:'api_error', code:'no_available_image_model' } , tried }, 502, context);
  }

  // --- 常规聊天（含 tools 两阶段） ---
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const hasTools = tools.length > 0;
  const tool_choice = body.tool_choice ?? 'auto';
  const hasToolResults = messages.some(m => m.role === 'tool');
  const withTools = hasTools ? { toolSystemPrompt: buildToolsSystemPrompt(tools, tool_choice) } : null;

  const typliMessages = transformMessagesForUpstream(messages, withTools);
  const upstreamPayload = { slug:'free-no-sign-up-chatgpt', modelId: upstreamModel, id: session_id, messages: typliMessages, trigger:'submit-message' };

  const { signal, cancel } = abortable(context.upstream.timeout_ms);
  let upstreamRes;
  try {
    upstreamRes = await fetch(context.upstream.chat_url, {
      method:'POST', headers: upstreamHeaders(context,'chat'), body: JSON.stringify(upstreamPayload), signal
    });
  } catch (e) {
    cancel();
    return json({ error:{ message:`Upstream connection failed: ${String(e)}`, type:'api_error', code:'upstream_unreachable' }}, 502, context);
  }
  if (!upstreamRes.ok || !upstreamRes.body) {
    cancel();
    const text = await safeText(upstreamRes);
    return json({ error:{ message:`Upstream error (${upstreamRes.status}): ${truncate(text,500)}`, type:'api_error', code:'upstream_error' }}, 502, context);
  }

  if (hasTools && !hasToolResults) {
    const { text, error } = await collectSSEText(upstreamRes.body);
    cancel();
    if (error) return json({ error:{ message:error, type:'api_error', code:'upstream_stream_error' }}, 502, context);
    const calls = extractToolCallsFromText(text);
    if (calls.length>0) {
      return json({
        id:`chatcmpl-${context.request_id}`, object:'chat.completion', created:Math.floor(Date.now()/1000), model:modelInput,
        choices:[{ index:0, finish_reason:'tool_calls', message:{ role:'assistant',
          tool_calls: calls.map(c=>({ id:c.id, type:'function', function:{ name:c.name, arguments:c.arguments } }))}}],
        usage:null, session_id
      }, 200, context);
    }
    return json({
      id:`chatcmpl-${context.request_id}`, object:'chat.completion', created:Math.floor(Date.now()/1000), model:modelInput,
      choices:[{ index:0, finish_reason:'stop', message:{ role:'assistant', content:text }}], usage:null, session_id
    }, 200, context);
  }

  if (!wantStream) {
    const { text, error } = await collectSSEText(upstreamRes.body);
    cancel();
    if (error) return json({ error:{ message:error, type:'api_error', code:'upstream_stream_error' }}, 502, context);
    return json({
      id:`chatcmpl-${context.request_id}`, object:'chat.completion', created:Math.floor(Date.now()/1000), model:modelInput,
      choices:[{ index:0, finish_reason:'stop', message:{ role:'assistant', content:text }}], usage:null, session_id
    }, 200, context);
  }

  // SSE
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const writeData = (obj)=> writer.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));

  (async () => {
    try {
      const reader = upstreamRes.body.getReader();
      const dec = new TextDecoder();
      let buffer = '';

      await writeData(startChunk(context.request_id, modelInput));

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += dec.decode(value, { stream:true });
        const lines = buffer.split('\n'); buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw==='[DONE]') continue;
          let data; try { data = JSON.parse(raw); } catch { continue; }
          if (data?.type==='text-delta' && typeof data.delta==='string') {
            await writeData(deltaChunk(context.request_id, modelInput, data.delta));
          }
        }
      }

      await writeData(endChunk(context.request_id, modelInput, 'stop'));
      await writer.write(enc.encode('data: [DONE]\n\n'));
    } catch (e) {
      await writeData(deltaChunk(context.request_id, modelInput, `\n[proxy error: ${String(e)}]\n`));
      await writeData(endChunk(context.request_id, modelInput, 'stop'));
      await writer.write(enc.encode('data: [DONE]\n\n'));
    } finally {
      await writer.close();
      cancel();
    }
  })();

  return new Response(readable, {
    headers: corsHeaders({ 'Content-Type': 'text/event-stream', 'Cache-Control':'no-cache', 'x-request-id': context.request_id, 'x-session-id': session_id }),
  });
}

function extractPromptFromMessages(messages) {
  for (let i=messages.length-1; i>=0; i--) {
    const m = messages[i];
    if (m.role === 'user' && m.content) {
      if (typeof m.content === 'string') return m.content;
      if (Array.isArray(m.content)) {
        const t = m.content.map(p => (typeof p==='string'? p : (p?.text || ''))).filter(Boolean).join(' ');
        if (t) return t;
      }
      try { return serializeContent(m.content); } catch {}
    }
  }
  return '';
}

async function collectSSEText(stream) {
  try {
    const reader = stream.getReader();
    const dec = new TextDecoder();
    let buffer = '', total = '';
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      buffer += dec.decode(value, { stream:true });
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        try {
          const data = JSON.parse(raw);
          if (data?.type==='text-delta' && typeof data.delta==='string') total += data.delta;
        } catch {}
      }
    }
    return { text: total, error: null };
  } catch (e) { return { text:'', error:String(e) }; }
}

function startChunk(id, model) { return { id:`chatcmpl-${id}`, object:'chat.completion.chunk', created:Math.floor(Date.now()/1000), model, choices:[{ index:0, delta:{ role:'assistant' }, finish_reason:null }]}; }
function deltaChunk(id, model, content){ return { id:`chatcmpl-${id}`, object:'chat.completion.chunk', created:Math.floor(Date.now()/1000), model, choices:[{ index:0, delta:{ content }, finish_reason:null }]}; }
function endChunk(id, model, finish_reason='stop'){ return { id:`chatcmpl-${id}`, object:'chat.completion.chunk', created:Math.floor(Date.now()/1000), model, choices:[{ index:0, delta:{}, finish_reason }]}; }

// ------------------------- /v1/images/generations --------------------------

async function handleImagesGenerations(request, context) {
  let body; try { body = await request.json(); }
  catch { return json({ error:{ message:'Invalid JSON body', type:'invalid_request_error' }}, 400, context); }

  const modelInput = body.model || CONFIG.DEFAULT_IMAGE_MODEL;
  const upstreamModel = mapModel(modelInput);
  const prompt = body.prompt;
  if (!prompt || typeof prompt!=='string') {
    return json({ error:{ message:'`prompt` is required (string)', type:'invalid_request_error', code:'invalid_body' }}, 400, context);
  }
  const n = Number.isInteger(body.n) ? Math.max(1, Math.min(4, body.n)) : 1;
  const responseFormat = body.response_format === 'b64_json' ? 'b64_json' : 'url';
  const size = typeof body.size === 'string' ? body.size : '1024x1024'; // 占位

  const modelsToTry = [upstreamModel, ...context.image_fallbacks.map(mapModel)].filter((m,i,a)=>a.indexOf(m)===i);
  const tried=[];

  for (const m of modelsToTry) {
    const r = await tryTypliImage(prompt, m, context);
    tried.push({ model:m, ok:r.ok, status:r.status, code:r.code });
    if (r.ok) {
      const created = Math.floor(Date.now()/1000);
      const data=[];
      for (let i=0;i<n;i++){
        if (responseFormat==='b64_json') {
          const b64 = await fetchAsBase64(r.url).catch(()=>null);
          if (!b64) return json({ error:{ message:'Failed to convert image to base64', type:'api_error', code:'b64_convert_failed' }}, 502, context);
          data.push({ b64_json: b64 });
        } else data.push({ url: r.url });
      }
      return new Response(JSON.stringify({ created, data, model_used:m, tried }), {
        status: 200, headers: corsHeaders({ 'Content-Type':'application/json', 'x-request-id': context.request_id, 'x-image-model-used': m })
      });
    }
    if (!isCreditsError(r)) {
      return json({ error:{ message:r.message || `Upstream error (${r.status})`, type:'api_error', code:r.code || 'upstream_error' }, tried }, 502, context);
    }
  }

  return json({ error:{ message:'All candidate models failed. Upstream requires credits or refused your request.', type:'api_error', code:'no_available_image_model' }, tried }, 502, context);
}

function isCreditsError(r){ if(!r || r.ok) return false; const m=(r.message||'').toLowerCase(); return r.code==='out_of_credits'||m.includes('not enough credits')||m.includes('credit'); }

async function tryTypliImage(prompt, upstreamModel, context) {
  const payload = { prompt, model: upstreamModel };
  const { signal, cancel } = abortable(context.upstream.timeout_ms);
  try {
    const res = await fetch(context.upstream.image_url, {
      method:'POST', headers: upstreamHeaders(context,'image'), body: JSON.stringify(payload), signal
    });
    const status = res.status; let data=null; try{ data=await res.json(); }catch{}
    cancel();
    if (!res.ok) {
      const msg = (data && (data.error?.message || data.error || data.message)) ? (data.error?.message || data.error || data.message) : `HTTP ${status}`;
      const code = guessErrorCode(msg, status);
      return { ok:false, status, message: msg, code };
    }
    if (!data || !data.url) return { ok:false, status, message:'no url', code:'upstream_invalid_response' };
    return { ok:true, url:data.url, status:200 };
  } catch (e) {
    cancel();
    return { ok:false, status:502, message:`Upstream connection failed: ${String(e)}`, code:'upstream_unreachable' };
  }
}
function guessErrorCode(msg, status){ const m=(msg||'').toLowerCase(); if(m.includes('not enough credits')||m.includes('credit')) return 'out_of_credits'; if(status===403) return 'forbidden'; if(status===404) return 'not_found'; if(status===422) return 'unprocessable'; return 'upstream_error'; }

async function fetchAsBase64(url){ const r=await fetch(url); if(!r.ok) throw new Error('Fetch image failed'); const ab=await r.arrayBuffer(); let b=''; const by=new Uint8Array(ab); for(let i=0;i<by.length;i++) b+=String.fromCharCode(by[i]); return btoa(b); }

// ---------------------------- Dev Console (title 改名) ---------------------

function handleUI(request, context) {
  const origin = new URL(request.url).origin;
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<title>${CONFIG.PROJECT_NAME} v${CONFIG.PROJECT_VERSION} · Dev Console</title> <!-- ★ 浏览器表头改名 -->
<style>
:root { --bg:#121212; --panel:#1E1E1E; --border:#333; --text:#E0E0E0; --primary:#FFBF00; --ok:#66BB6A; --err:#CF6679; }
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial;background:var(--bg);color:var(--text);margin:0;display:grid;grid-template-columns:360px 1fr;height:100vh}
.sidebar{padding:16px;border-right:1px solid var(--border);overflow:auto}
.main{padding:16px;display:flex;flex-direction:column;gap:12px}
.box{background:#1a1a1a;border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px}
label{font-size:12px;color:#aaa;margin-bottom:6px;display:block}
input,select,textarea,button{width:100%;padding:10px;border:1px solid #444;background:#232323;color:#fff;border-radius:6px}
button{background:var(--primary);color:#000;border:none;font-weight:700;cursor:pointer}
.row{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.chat{flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px}
.msg{padding:12px;border-radius:8px;max-width:80%}
.msg.user{background:#333;align-self:flex-end}
.msg.ai{background:#232323;border:1px solid #333;align-self:flex-start}
.err{color:var(--err)}
img{max-width:100%;border-radius:8px;border:1px solid #333}
.code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#111;padding:8px;border-radius:6px;overflow:auto}
small{color:#888}
</style>
</head>
<body>
  <div class="sidebar">
    <div class="box">
      <h3 style="margin:0 0 8px 0">🔑 API</h3>
      <label>Endpoint</label>
      <div class="code">${origin}/v1/chat/completions</div>
      <label>Images</label>
      <div class="code">${origin}/v1/images/generations</div>
      <label>Auth (Bearer)</label>
      <input id="auth-key" type="password" placeholder="在此粘贴 API_MASTER_KEY" />
      <div class="row" style="margin-top:8px">
        <button id="save-key">保存</button>
        <button id="test-key">测试</button>
      </div>
      <small id="auth-status" style="display:block;margin-top:6px;color:#888">未配置</small>
    </div>
    <div class="box">
      <h3 style="margin:0 0 8px 0">💬 Chat</h3>
      <label>Model</label>
      <select id="chat-model">
        ${CONFIG.CHAT_MODELS.map(m => `<option value="${m}" ${m===CONFIG.DEFAULT_CHAT_MODEL?'selected':''}>${m}</option>`).join('')}
      </select>
      <label>Prompt</label>
      <textarea id="chat-prompt" rows="4">你好，请介绍一下你自己。</textarea>
      <div class="row">
        <button id="btn-chat">发送（SSE）</button>
        <button id="btn-chat-json">发送（JSON）</button>
      </div>
    </div>
    <div class="box">
      <h3 style="margin:0 0 8px 0">🎨 Image</h3>
      <label>Model</label>
      <select id="img-model">
        ${CONFIG.IMAGE_MODELS.map(m => `<option value="${m}" ${m===CONFIG.DEFAULT_IMAGE_MODEL?'selected':''}>${m}</option>`).join('')}
      </select>
      <label>Prompt</label>
      <textarea id="img-prompt" rows="3" placeholder="描述你想生成的图片...">A cozy cat reading a book</textarea>
      <button id="btn-image">生成图片</button>
    </div>
    <div class="box">
      <h3 style="margin:0 0 8px 0">ℹ️ 提示</h3>
      <small>此控制台仅用于本地/管理者调试。请遵守上游服务条款。</small>
    </div>
  </div>
  <div class="main">
    <div id="chat" class="chat"></div>
    <div class="box"><div id="logs" class="code"></div></div>
  </div>
<script>
const ENDPOINT_CHAT = '${origin}/v1/chat/completions';
const ENDPOINT_IMG  = '${origin}/v1/images/generations';

function log(s){ const el=document.getElementById('logs'); el.textContent += s + '\\n'; el.scrollTop=el.scrollHeight; }
function addMsg(role, text){ const c=document.getElementById('chat'); const d=document.createElement('div'); d.className='msg '+role; d.innerText=text; c.appendChild(d); d.scrollIntoView(); return d; }
function renderHTML(role, html){ const c=document.getElementById('chat'); const d=document.createElement('div'); d.className='msg '+role; d.innerHTML=html; c.appendChild(d); d.scrollIntoView(); return d; }

(function initAuthUI(){
  const keyInput = document.getElementById('auth-key');
  const statusEl = document.getElementById('auth-status');
  const saved = localStorage.getItem('master_key') || '';
  if (keyInput) keyInput.value = saved;
  if (statusEl) statusEl.textContent = saved ? '本地已保存（仅当前浏览器）' : '未配置';

  document.getElementById('save-key').onclick = () => {
    const k = (keyInput?.value || '').trim();
    if (k.length < 8) { statusEl.textContent = '❌ 太短了（至少 8 位）'; statusEl.style.color = '#CF6679'; return; }
    localStorage.setItem('master_key', k);
    statusEl.textContent = '✅ 已保存到本地（刷新后仍有效）'; statusEl.style.color = '#66BB6A';
  };
  document.getElementById('test-key').onclick = async () => {
    const k = (keyInput?.value || '').trim();
    if (!k) { statusEl.textContent = '❌ 先填写密钥'; statusEl.style.color = '#CF6679'; return; }
    try {
      const res = await fetch(\`${origin}/v1/models?include_meta=1\`, { headers: { 'Authorization': 'Bearer ' + k } });
      if (res.ok) { statusEl.textContent = '✅ 测试通过'; statusEl.style.color = '#66BB6A'; }
      else { const j = await res.json().catch(()=>({})); statusEl.textContent = \`❌ \${res.status} \${j?.error?.code || ''}\`; statusEl.style.color = '#CF6679'; }
    } catch (e) { statusEl.textContent = '❌ 网络错误：' + String(e); statusEl.style.color = '#CF6679'; }
  };
})();

function authHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const token = localStorage.getItem('master_key');
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}

async function doChat(stream=true){
  const model=document.getElementById('chat-model').value;
  const prompt=document.getElementById('chat-prompt').value.trim();
  if(!prompt) return;
  addMsg('user', prompt);
  const ai=addMsg('ai','▋');

  const body={ model, stream, messages:[{role:'user', content:prompt}] };
  try{
    const res=await fetch(ENDPOINT_CHAT,{method:'POST',headers:authHeaders(),body:JSON.stringify(body)});
    if(stream){
      if(!res.ok || !res.body){ ai.classList.add('err'); ai.textContent='[HTTP '+res.status+']'; return; }
      const reader=res.body.getReader(); const dec=new TextDecoder(); let full='';
      while(true){ const {done, value}=await reader.read(); if(done) break;
        const chunk=dec.decode(value,{stream:true}); const lines=chunk.split('\\n');
        for(const line of lines){ if(line.startsWith('data: ')){ const s=line.slice(6).trim(); if(s==='[DONE]') continue;
            try{ const obj=JSON.parse(s); const d=obj?.choices?.[0]?.delta; if(d?.content){ full+=d.content; ai.textContent=full+'▋'; } }catch{} } }
      }
      ai.textContent=full;
    }else{
      const j=await res.json();
      ai.textContent = j?.choices?.[0]?.message?.content || JSON.stringify(j);
    }
  }catch(e){ ai.classList.add('err'); ai.textContent='[Error] '+e.message; }
}

async function doImage(){
  const model=document.getElementById('img-model').value;
  const prompt=document.getElementById('img-prompt').value.trim();
  if(!prompt) return;
  addMsg('user','[image] '+prompt);

  const body={ model, prompt, n:1, size:'1024x1024', response_format:'url' };
  try{
    const res=await fetch(ENDPOINT_IMG,{method:'POST',headers:authHeaders(),body:JSON.stringify(body)});
    const j=await res.json();
    if(j?.data?.[0]?.url){
      renderHTML('ai', '<img src="'+j.data[0].url+'" alt="image" />');
    }else{
      addMsg('ai', JSON.stringify(j, null, 2));
    }
  }catch(e){ addMsg('ai','[Error] '+e.message); }
}

document.getElementById('btn-chat').onclick=()=>doChat(true);
document.getElementById('btn-chat-json').onclick=()=>doChat(false);
document.getElementById('btn-image').onclick=()=>doImage();
</script>
</body></html>`;
  return new Response(html, { headers: { 'Content-Type':'text/html; charset=utf-8' }});
}
