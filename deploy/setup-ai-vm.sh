#!/usr/bin/env bash
# AZ Dashboard — private AI model server (Ollama) on an Ubuntu VM.
# Best on a GPU VM (e.g. Standard_NC4as_T4_v3 with the "NVIDIA GPU Driver" extension).
# The VM must have NO public IP; only the app VM may reach port 11434.
#
# Run on the AI VM:  MODEL=qwen3:14b bash setup-ai-vm.sh
set -euo pipefail
MODEL=${MODEL:-qwen3:14b}

if command -v nvidia-smi >/dev/null && nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=name,memory.total --format=csv
else
  echo "WARNING: no NVIDIA GPU found. The model will run on the CPU and be slow."
  echo "On Azure, add the 'NVIDIA GPU Driver' extension to the VM, restart it, and run this again."
fi

command -v ollama >/dev/null || curl -fsSL https://ollama.com/install.sh | sh

sudo mkdir -p /etc/systemd/system/ollama.service.d
sudo tee /etc/systemd/system/ollama.service.d/azdash.conf >/dev/null <<EOF
[Service]
Environment="OLLAMA_HOST=0.0.0.0:11434"
Environment="OLLAMA_CONTEXT_LENGTH=16384"
Environment="OLLAMA_KEEP_ALIVE=24h"
Environment="OLLAMA_NUM_PARALLEL=2"
EOF
sudo systemctl daemon-reload
sudo systemctl restart ollama
sleep 3

ollama pull "$MODEL"
echo "Warming up the model…"
ollama run "$MODEL" "Reply with OK" >/dev/null

IP=$(hostname -I | awk '{print $1}')
echo
echo "AI server ready. On the app VM, set in /opt/azdash/backend/.env:"
echo "  AI_BASE_URL=http://$IP:11434/v1"
echo "  AI_MODEL=$MODEL"
echo "then: sudo systemctl restart azdash-backend"
echo "and check: cd /opt/azdash/backend && node scripts/ai-check.mjs <email> <password> http://127.0.0.1:3001"
