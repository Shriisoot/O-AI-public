// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — Curated Seed Catalog (layer 1 of the hybrid registry)
// Spec: _SPEC_ToolEcosystem_M22.md Decision 1. REAL metadata for genuine, well-
// known tools organized by CAPABILITY — not keyword-matched repositories. This is
// the offline, high-precision core; live providers (GitHub/GitLab/MCP-registry)
// enrich/extend it through the same IToolProvider interface. Extensible: append
// rows or load an external catalog file; nothing here is hardcoded into search.
// NOTE: this is tool *metadata* (reference), not tool code — execution is a
// separate, permission+governance+VM-gated pipeline (see execution.js).
// ════════════════════════════════════════════════════════════════════
'use strict';

// Compact row → full record. cats/caps/tags are space-or-comma lists.
function t(name, description, cats, caps, tags, repo, license, platforms, language, popularity, opts = {}) {
  const split = (v) => Array.isArray(v) ? v : String(v || '').split(/[,\s]+/).filter(Boolean);
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    name, description, provider: 'seed',
    categories: split(cats), capabilities: split(caps), tags: split(tags),
    repo: repo || null, homepage: opts.homepage || repo || null, license: license || 'unknown',
    platforms: split(platforms), language: language || 'unknown',
    popularity: popularity != null ? popularity : 50,
    maintenance: opts.maintenance != null ? opts.maintenance : 80,
    security: opts.security != null ? opts.security : 75,
    riskHint: opts.risk || null, // 'high'|'critical' for scanners/exploitation/etc.
    userRating: opts.rating != null ? opts.rating : null,
  };
}

const win = 'windows', lin = 'linux', mac = 'macos', all = 'windows linux macos';

const SEED = [
  // ── OSINT / Reconnaissance ──
  t('SpiderFoot', 'Automated OSINT reconnaissance that queries 200+ data sources for footprinting.', 'osint recon security', 'osint footprinting reconnaissance data-collection', 'osint port-scanner threat-intel', 'https://github.com/smicallef/spiderfoot', 'MIT', all, 'Python', 88, { risk: 'medium' }),
  t('Amass', 'In-depth attack-surface mapping and subdomain enumeration (OWASP).', 'osint recon web-security network', 'subdomain-enumeration dns-recon attack-surface', 'osint recon subdomains', 'https://github.com/owasp-amass/amass', 'Apache-2.0', all, 'Go', 90, { risk: 'medium' }),
  t('theHarvester', 'Gathers emails, subdomains, hosts, and names from public sources.', 'osint recon', 'email-osint subdomain-enumeration reconnaissance', 'osint email recon', 'https://github.com/laramies/theHarvester', 'GPL-2.0', all, 'Python', 82, { risk: 'low' }),
  t('Recon-ng', 'Full-featured web reconnaissance framework with modular data mining.', 'osint recon', 'reconnaissance data-mining osint', 'osint framework recon', 'https://github.com/lanmaster53/recon-ng', 'GPL-3.0', all, 'Python', 78, { risk: 'medium' }),
  t('Subfinder', 'Fast passive subdomain discovery tool (ProjectDiscovery).', 'osint recon web-security', 'subdomain-enumeration passive-recon', 'osint subdomains recon', 'https://github.com/projectdiscovery/subfinder', 'MIT', all, 'Go', 85, { risk: 'low' }),
  t('Photon', 'Fast crawler designed for OSINT that extracts URLs, emails, and secrets.', 'osint recon web-security', 'web-crawling osint data-extraction', 'osint crawler recon', 'https://github.com/s0md3v/Photon', 'GPL-3.0', all, 'Python', 76, { risk: 'low' }),
  t('Sherlock', 'Hunt down social-media accounts by username across many sites.', 'osint', 'username-search social-media-osint', 'osint username people-search', 'https://github.com/sherlock-project/sherlock', 'MIT', all, 'Python', 89, { risk: 'low' }),
  t('Maigret', 'Collect a dossier on a person by username from thousands of sites.', 'osint', 'username-search people-osint', 'osint username dossier', 'https://github.com/soxoj/maigret', 'MIT', all, 'Python', 80, { risk: 'low' }),
  t('GHunt', 'Investigate Google accounts by email, Gaia ID, or documents.', 'osint', 'email-osint google-osint people-osint', 'osint google email', 'https://github.com/mxrch/GHunt', 'MIT', all, 'Python', 77, { risk: 'medium' }),
  t('Holehe', 'Check if an email is registered on 120+ sites via password-reset flows.', 'osint', 'email-osint account-discovery', 'osint email account', 'https://github.com/megadose/holehe', 'GPL-3.0', all, 'Python', 74, { risk: 'low' }),
  t('Sn1per', 'Automated attack-surface and vulnerability discovery framework.', 'osint recon web-security red-team', 'attack-surface vulnerability-scanning reconnaissance', 'osint recon pentest', 'https://github.com/1N3/Sn1per', 'Other', all, 'Shell', 72, { risk: 'high' }),
  t('Maltego', 'Interactive link-analysis and graph intelligence for OSINT.', 'osint recon', 'link-analysis graph-intelligence osint', 'osint graph intel', 'https://www.maltego.com', 'Commercial', all, 'Java', 79, { homepage: 'https://www.maltego.com', risk: 'low' }),
  t('dnsrecon', 'DNS enumeration and reconnaissance.', 'osint recon network', 'dns-recon enumeration', 'osint dns recon', 'https://github.com/darkoperator/dnsrecon', 'GPL-2.0', all, 'Python', 70, { risk: 'low' }),
  t('Shodan CLI', 'Command-line access to the Shodan internet-of-things search engine.', 'osint recon network', 'internet-scanning device-search osint', 'osint shodan iot', 'https://github.com/achillean/shodan-python', 'MIT', all, 'Python', 75, { risk: 'medium' }),

  // ── Port scanning / Network ──
  t('Nmap', 'The de-facto network scanner: host discovery, port scanning, service/OS detection.', 'network port-scanner security recon', 'port-scanning host-discovery service-detection os-detection', 'port scanner network scanning nmap', 'https://github.com/nmap/nmap', 'NPSL', all, 'C', 96, { risk: 'high' }),
  t('RustScan', 'Ultra-fast modern port scanner that pipes open ports into Nmap.', 'network port-scanner security', 'port-scanning fast-scanning', 'port scanner fast network', 'https://github.com/RustScan/RustScan', 'GPL-3.0', all, 'Rust', 84, { risk: 'high' }),
  t('Masscan', 'Internet-scale TCP port scanner, asynchronous and extremely fast.', 'network port-scanner security', 'port-scanning mass-scanning', 'port scanner mass network', 'https://github.com/robertdavidgraham/masscan', 'AGPL-3.0', all, 'C', 83, { risk: 'high' }),
  t('Naabu', 'Fast SYN/CONNECT port scanner from ProjectDiscovery.', 'network port-scanner security', 'port-scanning', 'port scanner network', 'https://github.com/projectdiscovery/naabu', 'MIT', all, 'Go', 76, { risk: 'high' }),
  t('ZMap', 'Fast single-packet network scanner for internet-wide surveys.', 'network port-scanner security', 'port-scanning internet-scanning', 'port scanner network survey', 'https://github.com/zmap/zmap', 'Apache-2.0', lin + ' ' + mac, 'C', 78, { risk: 'high' }),
  t('Wireshark', 'The world-standard network protocol analyzer / packet capture.', 'network networking blue-team forensics', 'packet-capture protocol-analysis traffic-analysis', 'network packet sniffer pcap', 'https://gitlab.com/wireshark/wireshark', 'GPL-2.0', all, 'C', 94, { risk: 'medium' }),
  t('tcpdump', 'Command-line packet analyzer / capture.', 'network networking blue-team', 'packet-capture traffic-analysis', 'network packet pcap', 'https://github.com/the-tcpdump-group/tcpdump', 'BSD-3-Clause', lin + ' ' + mac, 'C', 85, { risk: 'medium' }),
  t('Netcat', 'The TCP/IP swiss-army knife for reading/writing network connections.', 'network networking utilities', 'networking port-listening data-transfer', 'network netcat tcp', 'https://nmap.org/ncat/', 'GPL-2.0', all, 'C', 80, { risk: 'medium' }),
  t('iperf3', 'Active measurement of maximum achievable network bandwidth.', 'network networking utilities', 'bandwidth-testing network-measurement', 'network bandwidth throughput', 'https://github.com/esnet/iperf', 'BSD-3-Clause', all, 'C', 74),
  t('Nuclei', 'Fast, template-based vulnerability scanner (ProjectDiscovery).', 'web-security network security red-team', 'vulnerability-scanning template-scanning', 'vuln scanner web security', 'https://github.com/projectdiscovery/nuclei', 'MIT', all, 'Go', 90, { risk: 'high' }),
  t('OpenVAS', 'Full-featured open-source vulnerability scanner (Greenbone).', 'network security blue-team', 'vulnerability-scanning', 'vuln scanner network', 'https://github.com/greenbone/openvas-scanner', 'GPL-2.0', lin, 'C', 82, { risk: 'high' }),

  // ── Web security ──
  t('OWASP ZAP', 'Open-source web-application security scanner and proxy.', 'web-security security blue-team', 'web-scanning proxy vulnerability-scanning', 'web security proxy dast', 'https://github.com/zaproxy/zaproxy', 'Apache-2.0', all, 'Java', 89, { risk: 'high' }),
  t('sqlmap', 'Automatic SQL injection detection and exploitation.', 'web-security red-team security', 'sql-injection database-exploitation', 'web sqli database', 'https://github.com/sqlmapproject/sqlmap', 'GPL-2.0', all, 'Python', 91, { risk: 'high' }),
  t('Nikto', 'Web server scanner that checks for dangerous files and misconfigurations.', 'web-security security', 'web-scanning misconfiguration-detection', 'web scanner server', 'https://github.com/sullo/nikto', 'GPL-2.0', all, 'Perl', 79, { risk: 'high' }),
  t('ffuf', 'Fast web fuzzer for content and parameter discovery.', 'web-security red-team', 'web-fuzzing content-discovery', 'web fuzzer directory', 'https://github.com/ffuf/ffuf', 'MIT', all, 'Go', 86, { risk: 'high' }),
  t('Gobuster', 'Directory/file, DNS and vhost brute-forcer.', 'web-security red-team recon', 'content-discovery brute-forcing dns-recon', 'web directory brute', 'https://github.com/OJ/gobuster', 'Apache-2.0', all, 'Go', 84, { risk: 'high' }),
  t('WPScan', 'WordPress security scanner for vulnerabilities and misconfigurations.', 'web-security security', 'wordpress-scanning vulnerability-scanning', 'web wordpress scanner', 'https://github.com/wpscanteam/wpscan', 'Other', all, 'Ruby', 77, { risk: 'high' }),
  t('Burp Suite', 'Industry-standard web-app security testing platform.', 'web-security security red-team', 'web-proxy vulnerability-scanning intercepting', 'web proxy security', 'https://portswigger.net/burp', 'Commercial', all, 'Java', 93, { homepage: 'https://portswigger.net/burp', risk: 'high' }),

  // ── Red team / Exploitation (authorized testing) ──
  t('Metasploit Framework', 'The standard framework for developing and executing exploit code against remote targets (authorized testing).', 'red-team security', 'exploitation payload-generation post-exploitation', 'pentest exploit framework', 'https://github.com/rapid7/metasploit-framework', 'BSD-3-Clause', all, 'Ruby', 92, { risk: 'critical' }),
  t('BloodHound', 'Active Directory attack-path analysis and defensive auditing.', 'red-team blue-team security', 'ad-analysis attack-path-mapping', 'ad bloodhound graph', 'https://github.com/BloodHoundAD/BloodHound', 'GPL-3.0', all, 'TypeScript', 87, { risk: 'high' }),
  t('Impacket', 'Python classes for working with network protocols (SMB, Kerberos, etc.).', 'red-team blue-team network security', 'protocol-manipulation smb kerberos', 'pentest smb protocols', 'https://github.com/fortra/impacket', 'Apache-1.1', all, 'Python', 88, { risk: 'high' }),
  t('CrackMapExec', 'Post-exploitation and network assessment for AD environments.', 'red-team security', 'post-exploitation network-assessment', 'pentest ad network', 'https://github.com/Porchetta-Industries/CrackMapExec', 'BSD-2-Clause', all, 'Python', 81, { risk: 'critical' }),
  t('Responder', 'LLMNR/NBT-NS/MDNS poisoner for AD assessment (authorized).', 'red-team security network', 'network-poisoning credential-capture', 'pentest ad network', 'https://github.com/lgandx/Responder', 'GPL-3.0', lin, 'Python', 79, { risk: 'critical' }),
  t('Hashcat', 'World-fastest password recovery / hash cracking (GPU).', 'red-team security', 'password-cracking hash-cracking', 'password hash gpu', 'https://github.com/hashcat/hashcat', 'MIT', all, 'C', 90, { risk: 'high' }),
  t('John the Ripper', 'Classic password security auditing and recovery tool.', 'red-team security', 'password-cracking hash-cracking', 'password hash audit', 'https://github.com/openwall/john', 'GPL-2.0', all, 'C', 86, { risk: 'high' }),
  t('Hydra', 'Fast network login brute-forcer supporting many protocols (authorized).', 'red-team security network', 'brute-forcing credential-testing', 'password brute login', 'https://github.com/vanhauser-thc/thc-hydra', 'AGPL-3.0', all, 'C', 82, { risk: 'critical' }),
  t('Aircrack-ng', 'Wi-Fi network security auditing suite.', 'red-team security network', 'wifi-auditing packet-capture', 'wifi wireless audit', 'https://github.com/aircrack-ng/aircrack-ng', 'GPL-2.0', all, 'C', 80, { risk: 'high' }),

  // ── Blue team / DFIR / Malware / RE ──
  t('Wazuh', 'Open-source SIEM and XDR for threat detection and response.', 'blue-team security', 'siem threat-detection log-analysis', 'siem blue detection', 'https://github.com/wazuh/wazuh', 'GPL-2.0', all, 'C', 88, { risk: 'low' }),
  t('Suricata', 'High-performance network IDS/IPS and security monitoring.', 'blue-team network security', 'intrusion-detection network-monitoring', 'ids ips network', 'https://github.com/OISF/suricata', 'GPL-2.0', all, 'C', 85, { risk: 'low' }),
  t('Zeek', 'Powerful network analysis framework (formerly Bro).', 'blue-team network forensics', 'network-analysis traffic-analysis', 'network ids analysis', 'https://github.com/zeek/zeek', 'BSD-3-Clause', lin + ' ' + mac, 'C++', 82, { risk: 'low' }),
  t('Velociraptor', 'Endpoint visibility and digital-forensics collection at scale.', 'blue-team forensics incident-response', 'endpoint-forensics threat-hunting', 'dfir endpoint hunt', 'https://github.com/Velocidex/velociraptor', 'AGPL-3.0', all, 'Go', 83, { risk: 'low' }),
  t('TheHive', 'Scalable security incident response platform.', 'blue-team incident-response', 'incident-response case-management', 'soc ir case', 'https://github.com/TheHive-Project/TheHive', 'AGPL-3.0', all, 'Scala', 78, { risk: 'low' }),
  t('MISP', 'Threat-intelligence sharing platform.', 'blue-team incident-response', 'threat-intelligence ioc-sharing', 'threat-intel ioc', 'https://github.com/MISP/MISP', 'AGPL-3.0', lin, 'PHP', 80, { risk: 'low' }),
  t('Volatility 3', 'Advanced memory forensics framework.', 'forensics malware-analysis blue-team', 'memory-forensics malware-analysis', 'dfir memory forensics', 'https://github.com/volatilityfoundation/volatility3', 'Other', all, 'Python', 84, { risk: 'low' }),
  t('Autopsy', 'Digital-forensics platform / GUI for The Sleuth Kit.', 'forensics blue-team', 'disk-forensics evidence-analysis', 'dfir disk forensics', 'https://github.com/sleuthkit/autopsy', 'Apache-2.0', all, 'Java', 79, { risk: 'low' }),
  t('YARA', 'Pattern-matching engine for identifying and classifying malware.', 'malware-analysis blue-team', 'malware-detection pattern-matching', 'malware yara rules', 'https://github.com/VirusTotal/yara', 'BSD-3-Clause', all, 'C', 86, { risk: 'low' }),
  t('Ghidra', 'NSA-developed software reverse-engineering suite.', 'reverse-engineering malware-analysis', 'disassembly decompilation reverse-engineering', 're disassembler decompiler', 'https://github.com/NationalSecurityAgency/ghidra', 'Apache-2.0', all, 'Java', 91, { risk: 'medium' }),
  t('radare2', 'Portable reverse-engineering framework and command-line toolset.', 'reverse-engineering malware-analysis', 'disassembly debugging reverse-engineering', 're disassembler debugger', 'https://github.com/radareorg/radare2', 'LGPL-3.0', all, 'C', 85, { risk: 'medium' }),
  t('Cutter', 'Free/open reverse-engineering GUI powered by Rizin.', 'reverse-engineering', 'disassembly decompilation', 're gui disassembler', 'https://github.com/rizinorg/cutter', 'GPL-3.0', all, 'C++', 78, { risk: 'medium' }),
  t('x64dbg', 'Open-source x64/x32 debugger for Windows.', 'reverse-engineering windows', 'debugging disassembly', 're debugger windows', 'https://github.com/x64dbg/x64dbg', 'GPL-3.0', win, 'C++', 82, { risk: 'medium' }),

  // ── Cloud security ──
  t('Prowler', 'AWS/Azure/GCP security best-practices assessment and auditing.', 'cloud-security cloud security', 'cloud-auditing compliance-scanning', 'cloud aws audit', 'https://github.com/prowler-cloud/prowler', 'Apache-2.0', all, 'Python', 86, { risk: 'medium' }),
  t('ScoutSuite', 'Multi-cloud security auditing tool.', 'cloud-security cloud', 'cloud-auditing posture-assessment', 'cloud audit posture', 'https://github.com/nccgroup/ScoutSuite', 'GPL-2.0', all, 'Python', 80, { risk: 'medium' }),
  t('Trivy', 'Comprehensive vulnerability/misconfig scanner for containers and IaC.', 'cloud-security devops docker security', 'container-scanning vulnerability-scanning iac-scanning', 'container vuln scan', 'https://github.com/aquasecurity/trivy', 'Apache-2.0', all, 'Go', 90, { risk: 'low' }),
  t('Pacu', 'AWS exploitation framework for offensive cloud security testing.', 'cloud-security red-team cloud', 'cloud-exploitation aws-testing', 'cloud aws pentest', 'https://github.com/RhinoSecurityLabs/pacu', 'BSD-3-Clause', all, 'Python', 74, { risk: 'high' }),

  // ── AI / ML / LLM ──
  t('PyTorch', 'Tensors and dynamic neural networks with strong GPU acceleration.', 'ai ml programming', 'deep-learning tensor-computation model-training', 'ai ml deep-learning', 'https://github.com/pytorch/pytorch', 'BSD-3-Clause', all, 'Python', 98, { risk: 'low' }),
  t('TensorFlow', 'End-to-end open-source machine-learning platform.', 'ai ml', 'deep-learning model-training', 'ai ml deep-learning', 'https://github.com/tensorflow/tensorflow', 'Apache-2.0', all, 'C++', 95, { risk: 'low' }),
  t('Hugging Face Transformers', 'State-of-the-art models for text, vision, and audio.', 'ai ml llm', 'transformers nlp model-inference model-training', 'ai llm nlp transformers', 'https://github.com/huggingface/transformers', 'Apache-2.0', all, 'Python', 97, { risk: 'low' }),
  t('LangChain', 'Framework for building applications with LLMs (chains, agents, RAG).', 'ai llm programming', 'llm-orchestration rag agents', 'llm agents rag', 'https://github.com/langchain-ai/langchain', 'MIT', all, 'Python', 92, { risk: 'low' }),
  t('Ollama', 'Run large language models locally with a simple CLI/API.', 'ai llm', 'local-llm model-serving inference', 'llm local inference', 'https://github.com/ollama/ollama', 'MIT', all, 'Go', 94, { risk: 'low' }),
  t('llama.cpp', 'LLM inference in C/C++ with GGUF quantization (CPU/GPU).', 'ai llm', 'llm-inference quantization local-llm', 'llm gguf inference', 'https://github.com/ggerganov/llama.cpp', 'MIT', all, 'C++', 96, { risk: 'low' }),
  t('vLLM', 'High-throughput, memory-efficient LLM inference and serving.', 'ai llm', 'llm-serving inference throughput', 'llm serving inference', 'https://github.com/vllm-project/vllm', 'Apache-2.0', lin, 'Python', 90, { risk: 'low' }),
  t('LM Studio', 'Desktop app to discover, download, and run local LLMs.', 'ai llm', 'local-llm model-management inference', 'llm local desktop', 'https://lmstudio.ai', 'Freemium', all, 'JavaScript', 85, { homepage: 'https://lmstudio.ai', risk: 'low' }),
  t('scikit-learn', 'Classic machine-learning algorithms for Python.', 'ml scientific programming', 'machine-learning classification regression clustering', 'ml classic sklearn', 'https://github.com/scikit-learn/scikit-learn', 'BSD-3-Clause', all, 'Python', 93, { risk: 'low' }),
  t('ONNX Runtime', 'Cross-platform accelerated ML inference engine.', 'ai ml', 'model-inference acceleration', 'ai onnx inference', 'https://github.com/microsoft/onnxruntime', 'MIT', all, 'C++', 88, { risk: 'low' }),
  t('Whisper', 'Robust speech recognition via large-scale weak supervision.', 'ai speech audio', 'speech-to-text transcription', 'ai speech asr transcription', 'https://github.com/openai/whisper', 'MIT', all, 'Python', 92, { risk: 'low' }),

  // ── Image / Video / Video generation / Audio ──
  t('Stable Diffusion WebUI', 'Browser interface for Stable Diffusion image generation.', 'ai image image-generation media', 'image-generation text-to-image', 'ai image generator diffusion', 'https://github.com/AUTOMATIC1111/stable-diffusion-webui', 'AGPL-3.0', all, 'Python', 94, { risk: 'low' }),
  t('ComfyUI', 'Node-based interface for Stable Diffusion image and video generation.', 'ai image video video-generation media', 'image-generation video-generation workflow', 'ai image video generator', 'https://github.com/comfyanonymous/ComfyUI', 'GPL-3.0', all, 'Python', 93, { risk: 'low' }),
  t('AnimateDiff', 'Animate personalized text-to-image diffusion models into video.', 'ai video video-generation media', 'video-generation animation text-to-video', 'ai video generator animation', 'https://github.com/guoyww/AnimateDiff', 'Apache-2.0', all, 'Python', 82, { risk: 'low' }),
  t('Deforum', 'Animation/video generation toolkit for Stable Diffusion.', 'ai video video-generation media', 'video-generation animation', 'ai video generator animation', 'https://github.com/deforum-art/deforum-stable-diffusion', 'MIT', all, 'Python', 76, { risk: 'low' }),
  t('Stable Video Diffusion', 'Image-to-video generative model.', 'ai video video-generation media', 'video-generation image-to-video', 'ai video generator', 'https://github.com/Stability-AI/generative-models', 'MIT', all, 'Python', 84, { risk: 'low' }),
  t('FFmpeg', 'Complete cross-platform solution to record, convert, and stream A/V.', 'media video audio utilities', 'video-encoding transcoding audio-processing', 'video audio convert encode', 'https://github.com/FFmpeg/FFmpeg', 'LGPL-2.1', all, 'C', 97, { risk: 'low' }),
  t('ImageMagick', 'Create, edit, compose, and convert bitmap images.', 'media image utilities', 'image-processing image-conversion', 'image convert edit', 'https://github.com/ImageMagick/ImageMagick', 'Other', all, 'C', 90, { risk: 'low' }),
  t('GIMP', 'GNU Image Manipulation Program — full raster image editor.', 'media image', 'image-editing photo-retouching', 'image editor photo', 'https://gitlab.gnome.org/GNOME/gimp', 'GPL-3.0', all, 'C', 88, { risk: 'low' }),
  t('Inkscape', 'Professional vector graphics editor.', 'media image', 'vector-editing illustration', 'image vector svg', 'https://gitlab.com/inkscape/inkscape', 'GPL-3.0', all, 'C++', 85, { risk: 'low' }),
  t('Blender', 'Free/open 3D creation suite: modeling, animation, rendering, VFX.', '3d media game-dev', '3d-modeling animation rendering video-editing', '3d modeling animation render', 'https://github.com/blender/blender', 'GPL-3.0', all, 'C++', 95, { risk: 'low' }),
  t('OBS Studio', 'Free/open software for video recording and live streaming.', 'media video', 'screen-recording live-streaming', 'video record stream', 'https://github.com/obsproject/obs-studio', 'GPL-2.0', all, 'C', 92, { risk: 'low' }),
  t('Audacity', 'Multi-track audio editor and recorder.', 'media audio', 'audio-editing recording', 'audio editor record', 'https://github.com/audacity/audacity', 'GPL-2.0', all, 'C++', 87, { risk: 'low' }),
  t('HandBrake', 'Open-source video transcoder.', 'media video utilities', 'video-transcoding conversion', 'video convert transcode', 'https://github.com/HandBrake/HandBrake', 'GPL-2.0', all, 'C', 83, { risk: 'low' }),

  // ── OCR / PDF / Office ──
  t('Tesseract OCR', 'Leading open-source OCR engine (100+ languages).', 'ocr media utilities', 'ocr text-recognition', 'ocr text recognition', 'https://github.com/tesseract-ocr/tesseract', 'Apache-2.0', all, 'C++', 90, { risk: 'low' }),
  t('PaddleOCR', 'Practical ultra-lightweight OCR system, multilingual.', 'ocr ai media', 'ocr text-recognition layout-analysis', 'ocr text recognition', 'https://github.com/PaddlePaddle/PaddleOCR', 'Apache-2.0', all, 'Python', 86, { risk: 'low' }),
  t('Poppler', 'PDF rendering library and command-line utilities.', 'pdf utilities', 'pdf-rendering pdf-extraction', 'pdf render extract', 'https://gitlab.freedesktop.org/poppler/poppler', 'GPL-2.0', all, 'C++', 80, { risk: 'low' }),
  t('qpdf', 'Structural, content-preserving PDF transformations.', 'pdf utilities', 'pdf-transformation pdf-repair', 'pdf transform', 'https://github.com/qpdf/qpdf', 'Apache-2.0', all, 'C++', 76, { risk: 'low' }),
  t('Pandoc', 'Universal document converter between markup formats.', 'office productivity utilities', 'document-conversion markup', 'document convert markdown', 'https://github.com/jgm/pandoc', 'GPL-2.0', all, 'Haskell', 89, { risk: 'low' }),
  t('LibreOffice', 'Full free/open office productivity suite.', 'office productivity', 'documents spreadsheets presentations', 'office documents suite', 'https://github.com/LibreOffice/core', 'MPL-2.0', all, 'C++', 90, { risk: 'low' }),

  // ── Programming / Dev tools / Formatters ──
  t('Visual Studio Code', 'Extensible, lightweight source-code editor.', 'programming devtools', 'code-editing debugging extensions', 'editor ide code', 'https://github.com/microsoft/vscode', 'MIT', all, 'TypeScript', 98, { risk: 'low' }),
  t('Git', 'Distributed version-control system.', 'programming devtools utilities', 'version-control', 'git vcs version-control', 'https://github.com/git/git', 'GPL-2.0', all, 'C', 99, { risk: 'low' }),
  t('Black', 'The uncompromising Python code formatter.', 'programming devtools', 'code-formatting python-formatting', 'python formatter format', 'https://github.com/psf/black', 'MIT', all, 'Python', 92, { risk: 'low' }),
  t('Ruff', 'Extremely fast Python linter and code formatter, written in Rust.', 'programming devtools', 'linting code-formatting python-formatting', 'python formatter linter', 'https://github.com/astral-sh/ruff', 'MIT', all, 'Rust', 93, { risk: 'low' }),
  t('autopep8', 'Automatically format Python code to PEP 8.', 'programming devtools', 'code-formatting python-formatting', 'python formatter pep8', 'https://github.com/hhatto/autopep8', 'MIT', all, 'Python', 80, { risk: 'low' }),
  t('isort', 'Python utility to sort imports automatically.', 'programming devtools', 'import-sorting python-formatting', 'python formatter imports', 'https://github.com/PyCQA/isort', 'MIT', all, 'Python', 82, { risk: 'low' }),
  t('yapf', 'A formatter for Python files from Google.', 'programming devtools', 'code-formatting python-formatting', 'python formatter format', 'https://github.com/google/yapf', 'Apache-2.0', all, 'Python', 78, { risk: 'low' }),
  t('Pylint', 'Static code analysis and linting for Python.', 'programming devtools', 'linting static-analysis', 'python linter analysis', 'https://github.com/pylint-dev/pylint', 'GPL-2.0', all, 'Python', 84, { risk: 'low' }),
  t('mypy', 'Optional static type checker for Python.', 'programming devtools', 'type-checking static-analysis', 'python types checker', 'https://github.com/python/mypy', 'MIT', all, 'Python', 85, { risk: 'low' }),
  t('ESLint', 'Pluggable linting utility for JavaScript and TypeScript.', 'programming devtools', 'linting static-analysis', 'javascript linter', 'https://github.com/eslint/eslint', 'MIT', all, 'JavaScript', 90, { risk: 'low' }),
  t('Prettier', 'Opinionated code formatter for JS/TS/CSS/HTML and more.', 'programming devtools', 'code-formatting', 'javascript formatter', 'https://github.com/prettier/prettier', 'MIT', all, 'JavaScript', 91, { risk: 'low' }),
  t('Vite', 'Next-generation frontend build tool and dev server.', 'programming devtools', 'bundling dev-server build', 'javascript build bundler', 'https://github.com/vitejs/vite', 'MIT', all, 'TypeScript', 92, { risk: 'low' }),

  // ── Automation / Browser / Desktop ──
  t('Playwright', 'Reliable end-to-end browser automation and testing.', 'automation browser-automation programming', 'browser-automation e2e-testing scraping', 'browser automation testing', 'https://github.com/microsoft/playwright', 'Apache-2.0', all, 'TypeScript', 93, { risk: 'medium' }),
  t('Selenium', 'Browser automation framework and WebDriver.', 'automation browser-automation', 'browser-automation testing', 'browser automation webdriver', 'https://github.com/SeleniumHQ/selenium', 'Apache-2.0', all, 'Java', 90, { risk: 'medium' }),
  t('Puppeteer', 'High-level API to control Chrome/Chromium over DevTools.', 'automation browser-automation', 'browser-automation scraping pdf-generation', 'browser automation chrome', 'https://github.com/puppeteer/puppeteer', 'Apache-2.0', all, 'TypeScript', 89, { risk: 'medium' }),
  t('AutoHotkey', 'Scripting language for desktop automation on Windows.', 'automation desktop-automation windows', 'desktop-automation hotkeys scripting', 'desktop automation windows', 'https://github.com/AutoHotkey/AutoHotkey', 'GPL-2.0', win, 'C++', 84, { risk: 'medium' }),
  t('PyAutoGUI', 'Cross-platform GUI automation for humans (Python).', 'automation desktop-automation programming', 'desktop-automation input-control', 'desktop automation gui', 'https://github.com/asweigart/pyautogui', 'BSD-3-Clause', all, 'Python', 80, { risk: 'medium' }),

  // ── DevOps / Cloud / Containers ──
  t('Docker', 'Package and run applications in isolated containers.', 'devops docker virtualization', 'containerization image-building', 'docker container', 'https://github.com/moby/moby', 'Apache-2.0', all, 'Go', 97, { risk: 'medium' }),
  t('Kubernetes', 'Production-grade container orchestration.', 'devops kubernetes cloud', 'container-orchestration scaling', 'kubernetes orchestration', 'https://github.com/kubernetes/kubernetes', 'Apache-2.0', all, 'Go', 96, { risk: 'medium' }),
  t('Terraform', 'Infrastructure as code for provisioning cloud resources.', 'devops cloud', 'infrastructure-as-code provisioning', 'iac cloud provision', 'https://github.com/hashicorp/terraform', 'BUSL-1.1', all, 'Go', 93, { risk: 'medium' }),
  t('Ansible', 'Agentless automation for configuration management and deployment.', 'devops automation', 'configuration-management deployment', 'automation config deploy', 'https://github.com/ansible/ansible', 'GPL-3.0', all, 'Python', 90, { risk: 'medium' }),
  t('Prometheus', 'Systems monitoring and alerting toolkit.', 'devops', 'monitoring metrics alerting', 'monitoring metrics', 'https://github.com/prometheus/prometheus', 'Apache-2.0', all, 'Go', 92, { risk: 'low' }),
  t('Grafana', 'Open observability and data-visualization platform.', 'devops', 'dashboards visualization monitoring', 'monitoring dashboards', 'https://github.com/grafana/grafana', 'AGPL-3.0', all, 'TypeScript', 91, { risk: 'low' }),
  t('k9s', 'Terminal UI to manage Kubernetes clusters.', 'devops kubernetes utilities', 'kubernetes-management tui', 'kubernetes tui', 'https://github.com/derailed/k9s', 'Apache-2.0', all, 'Go', 85, { risk: 'low' }),

  // ── Database ──
  t('PostgreSQL', 'Advanced open-source relational database.', 'database', 'relational-database sql', 'database sql postgres', 'https://github.com/postgres/postgres', 'PostgreSQL', all, 'C', 95, { risk: 'low' }),
  t('SQLite', 'Self-contained, serverless, zero-config SQL database engine.', 'database utilities', 'embedded-database sql', 'database sql embedded', 'https://sqlite.org', 'Public-Domain', all, 'C', 94, { homepage: 'https://sqlite.org', risk: 'low' }),
  t('Redis', 'In-memory data structure store, cache, and message broker.', 'database', 'in-memory-store caching', 'database cache kv', 'https://github.com/redis/redis', 'RSALv2', all, 'C', 93, { risk: 'low' }),
  t('MongoDB', 'Document-oriented NoSQL database.', 'database', 'document-database nosql', 'database nosql document', 'https://github.com/mongodb/mongo', 'SSPL', all, 'C++', 90, { risk: 'low' }),
  t('DBeaver', 'Universal database tool and SQL client.', 'database devtools', 'database-management sql-client', 'database gui sql', 'https://github.com/dbeaver/dbeaver', 'Apache-2.0', all, 'Java', 86, { risk: 'low' }),

  // ── 3D / Game / Minecraft / Electronics / Robotics ──
  t('Godot Engine', 'Feature-packed, free/open 2D and 3D game engine.', 'game-dev 3d programming', 'game-development 2d 3d', 'game engine 2d 3d', 'https://github.com/godotengine/godot', 'MIT', all, 'C++', 92, { risk: 'low' }),
  t('PaperMC', 'High-performance Minecraft server software.', 'minecraft game-dev', 'minecraft-server plugins', 'minecraft server', 'https://github.com/PaperMC/Paper', 'GPL-3.0', all, 'Java', 84, { risk: 'low' }),
  t('Fabric', 'Lightweight, modular Minecraft modding toolchain.', 'minecraft game-dev', 'minecraft-modding', 'minecraft mods', 'https://github.com/FabricMC/fabric', 'Apache-2.0', all, 'Java', 80, { risk: 'low' }),
  t('Arduino IDE', 'Write, compile, and upload code to Arduino boards.', 'electronics iot', 'embedded-development firmware-upload', 'arduino embedded iot', 'https://github.com/arduino/arduino-ide', 'AGPL-3.0', all, 'TypeScript', 85, { risk: 'low' }),
  t('PlatformIO', 'Cross-platform IDE and toolchain for embedded development.', 'electronics iot devtools', 'embedded-development toolchain', 'embedded iot toolchain', 'https://github.com/platformio/platformio-core', 'Apache-2.0', all, 'Python', 82, { risk: 'low' }),
  t('KiCad', 'Open-source electronics design automation (schematics + PCB).', 'electronics', 'pcb-design schematic-capture', 'electronics pcb eda', 'https://gitlab.com/kicad/code/kicad', 'GPL-3.0', all, 'C++', 84, { risk: 'low' }),
  t('ROS 2', 'Robot Operating System — middleware for robotics.', 'robotics', 'robotics middleware', 'robotics ros middleware', 'https://github.com/ros2/ros2', 'Apache-2.0', all, 'C++', 86, { risk: 'low' }),

  // ── Scientific / Utilities ──
  t('NumPy', 'Fundamental package for scientific computing with Python.', 'scientific programming ml', 'numerical-computing arrays', 'science numpy arrays', 'https://github.com/numpy/numpy', 'BSD-3-Clause', all, 'Python', 96, { risk: 'low' }),
  t('Pandas', 'Powerful data-analysis and manipulation library for Python.', 'scientific programming', 'data-analysis dataframes', 'science data pandas', 'https://github.com/pandas-dev/pandas', 'BSD-3-Clause', all, 'Python', 95, { risk: 'low' }),
  t('Jupyter', 'Interactive computing notebooks for data science.', 'scientific programming education', 'notebooks interactive-computing', 'science notebook jupyter', 'https://github.com/jupyter/notebook', 'BSD-3-Clause', all, 'Python', 93, { risk: 'low' }),
  t('jq', 'Lightweight, flexible command-line JSON processor.', 'utilities devtools', 'json-processing', 'json cli utility', 'https://github.com/jqlang/jq', 'MIT', all, 'C', 90, { risk: 'low' }),
  t('ripgrep', 'Extremely fast recursive line-oriented search tool.', 'utilities devtools', 'text-search grep', 'search grep cli', 'https://github.com/BurntSushi/ripgrep', 'MIT', all, 'Rust', 92, { risk: 'low' }),
  t('fzf', 'Blazing-fast general-purpose command-line fuzzy finder.', 'utilities', 'fuzzy-finding', 'cli fuzzy finder', 'https://github.com/junegunn/fzf', 'MIT', all, 'Go', 90, { risk: 'low' }),
  t('7-Zip', 'High-ratio file archiver.', 'utilities windows', 'archiving compression', 'archive zip compress', 'https://github.com/ip7z/7zip', 'LGPL-2.1', win, 'C++', 88, { risk: 'low' }),
  t('curl', 'Command-line tool and library for transferring data with URLs.', 'utilities networking devtools', 'http-client data-transfer', 'http curl download', 'https://github.com/curl/curl', 'curl', all, 'C', 96, { risk: 'low' }),
];

// Basic sanity: unique ids.
const _ids = new Set();
for (const e of SEED) { if (_ids.has(e.id)) throw new Error('duplicate seed tool id: ' + e.id); _ids.add(e.id); }

module.exports = { SEED, buildTool: t };
