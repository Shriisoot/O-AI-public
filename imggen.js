// imggen.js — O-AI Image Generation
// Supports: AUTOMATIC1111 SD WebUI (localhost:7860), Hugging Face API
'use strict';
const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const os    = require('os');

const SD_API = 'http://127.0.0.1:7860';
const SD_API_ALT = 'http://127.0.0.1:7861';

function httpGet(url, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const req = proto.get(url, { timeout }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function httpPost(url, body, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const proto = url.startsWith('https') ? https : http;
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname, port: urlObj.port || (url.startsWith('https') ? 443 : 80),
      path: urlObj.pathname + urlObj.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      timeout,
    };
    const req = proto.request(options, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(data);
    req.end();
  });
}

// Check if Stable Diffusion WebUI is running
async function checkSD() {
  for (const url of [SD_API, SD_API_ALT]) {
    try {
      const r = await httpGet(url + '/sdapi/v1/samplers', 3000);
      if (r.status === 200) return url;
    } catch {}
  }
  return null;
}

// Get available models
async function getSDModels(baseUrl) {
  try {
    const r = await httpGet(baseUrl + '/sdapi/v1/sd-models', 5000);
    if (r.status === 200) return JSON.parse(r.body).map(m => m.title);
  } catch {}
  return [];
}

// Generate image with SD WebUI
async function generateWithSD(baseUrl, prompt, options = {}) {
  const payload = {
    prompt: prompt,
    negative_prompt: options.negative || 'blurry, bad quality, distorted, ugly, low resolution, nsfw, watermark, text, signature',
    steps: options.steps || 25,
    cfg_scale: options.cfg || 7,
    width: options.width || 512,
    height: options.height || 512,
    sampler_index: options.sampler || 'DPM++ 2M Karras',
    seed: options.seed || -1,
    n_iter: 1,
    batch_size: 1,
  };

  const r = await httpPost(baseUrl + '/sdapi/v1/txt2img', payload, 180000);
  if (r.status !== 200) throw new Error('SD WebUI returned ' + r.status);
  const data = JSON.parse(r.body);
  if (!data.images?.[0]) throw new Error('No image in response');
  return data.images[0]; // base64 PNG
}

// Generate with img2img
async function generateImg2ImgWithSD(baseUrl, prompt, initImageBase64, options = {}) {
  const payload = {
    prompt, init_images: [initImageBase64],
    negative_prompt: options.negative || 'blurry, bad quality, distorted',
    denoising_strength: options.strength || 0.75,
    steps: options.steps || 25, cfg_scale: options.cfg || 7,
    width: options.width || 512, height: options.height || 512,
  };
  const r = await httpPost(baseUrl + '/sdapi/v1/img2img', payload, 180000);
  if (r.status !== 200) throw new Error('SD WebUI returned ' + r.status);
  const data = JSON.parse(r.body);
  return data.images?.[0];
}

// Save generated image to disk
function saveGeneratedImage(base64data, outputDir) {
  const filename = 'oai-gen-' + Date.now() + '.png';
  const filepath = path.join(outputDir, filename);
  const buffer = Buffer.from(base64data, 'base64');
  fs.writeFileSync(filepath, buffer);
  return filepath;
}

// Get setup instructions
function getSetupInstructions() {
  return {
    title: 'Stable Diffusion Not Detected',
    steps: [
      '1. Install AUTOMATIC1111 Stable Diffusion WebUI:',
      '   Windows: https://github.com/AUTOMATIC1111/stable-diffusion-webui',
      '   Run: webui-user.bat',
      '',
      '2. Enable API access in webui-user.bat:',
      '   Add "--api" to COMMANDLINE_ARGS',
      '   Example: set COMMANDLINE_ARGS=--api',
      '',
      '3. Download a model (checkpoint) from:',
      '   https://civitai.com or https://huggingface.co',
      '   Place .safetensors file in models/Stable-diffusion/',
      '',
      '4. Restart SD WebUI, then come back and try again.',
    ]
  };
}

module.exports = { checkSD, getSDModels, generateWithSD, generateImg2ImgWithSD, saveGeneratedImage, getSetupInstructions };
