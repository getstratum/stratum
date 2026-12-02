/**
 * lib/guardrail-kinds.js — the kinds of external guardrail (ADR-0024): what
 * each checks, where the text goes, and what it needs. Apart from
 * lib/guardrails.js so the console's pages can read it too.
 */

import { M, tr } from './i18n.js'

/**
 * The kinds: what each checks, where the text goes, and what it needs.
 * url: 'required' | 'optional' (the service's own address otherwise);
 * secret: 'required' | 'optional'; settings: [name, required].
 */
export const KINDS = tr({
  azure_prompt_shields: {
    label: M('Azure AI Content Safety: Prompt Shields'),
    checks: M('Ataques en lo que escribe una persona y en lo que devuelven las herramientas (inyección de instrucciones).'),
    goesTo: M('Tu recurso de Azure AI Content Safety (Microsoft).'),
    stages: ['input'], url: 'required', secret: 'required', settings: [],
    urlHint: M('El endpoint del recurso: https://nombre.cognitiveservices.azure.com'),
    secretHint: M('La key del recurso.'),
  },
  azure_content_safety: {
    label: M('Azure AI Content Safety: categorías de daño'),
    checks: M('Odio, contenido sexual, violencia y autolesiones, con un nivel de severidad.'),
    goesTo: M('Tu recurso de Azure AI Content Safety (Microsoft).'),
    stages: ['input', 'output'], url: 'required', secret: 'required', settings: [['severity', false]],
    urlHint: M('El endpoint del recurso: https://nombre.cognitiveservices.azure.com'),
    secretHint: M('La key del recurso.'),
  },
  aws_bedrock: {
    label: M('Amazon Bedrock Guardrails'),
    checks: M('Lo que configuraste en el guardrail de AWS: temas, palabras, datos sensibles, ataques al prompt.'),
    goesTo: M('Amazon Bedrock, en la región que indiques (AWS).'),
    stages: ['input', 'output'], url: 'optional', secret: 'required',
    settings: [['region', true], ['guardrail_id', true], ['guardrail_version', false]],
    urlHint: M('Opcional: otro endpoint de bedrock-runtime (por ejemplo, uno privado de tu VPC).'),
    secretHint: M('ID de access key y secret, separados por dos puntos: AKIA…:secreto. Con permiso bedrock:ApplyGuardrail.'),
  },
  lakera: {
    label: M('Lakera Guard'),
    checks: M('Inyección de prompts, jailbreaks, datos personales y lo que configures en el proyecto de Lakera.'),
    goesTo: M('Lakera (Check Point), en su nube o en tu instalación.'),
    stages: ['input', 'output'], url: 'optional', secret: 'required', settings: [['project_id', false]],
    urlHint: M('Opcional: otra dirección de la API v2/guard (por ejemplo, una instalación propia).'),
    secretHint: M('La API key de Lakera.'),
  },
  openai_moderation: {
    label: M('OpenAI moderation'),
    checks: M('Acoso, odio, autolesiones, contenido sexual, violencia y actividades ilícitas.'),
    goesTo: M('OpenAI, o el servicio compatible que indiques.'),
    stages: ['input', 'output'], url: 'optional', secret: 'optional', settings: [['model', false]],
    urlHint: M('Opcional: la base de un servicio compatible (https://api.openai.com/v1 si no).'),
    secretHint: M('La API key.'),
  },
  llama_guard: {
    label: M('Llama Guard (en tus servidores)'),
    checks: M('Las categorías de riesgo de Llama Guard (S1 a S14): delitos, odio, armas, autolesiones y otras.'),
    goesTo: M('Tus propios servidores: el texto no sale de tu red.'),
    stages: ['input', 'output'], url: 'required', secret: 'optional', settings: [['model', true]],
    urlHint: M('La base de una API compatible con OpenAI (vLLM, Ollama, TGI): http://llama-guard.interno:8000/v1'),
    secretHint: M('Opcional: el token del servidor.'),
  },
})

