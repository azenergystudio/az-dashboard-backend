# AZ Dashboard – test deployment on Azure

One small Ubuntu VM runs the frontend and the backend behind Caddy (automatic HTTPS).
The database is Azure Database for PostgreSQL. Both fit the Azure free account
(12 months: 750 h/month of a B1s Linux VM and of a B1ms PostgreSQL server).
The AI model needs a GPU VM, which a free trial cannot create (see part 3).

```
Internet ──HTTPS──> App VM (B1s, Ubuntu 24.04)
                      Caddy :443 ─┬─ /      -> frontend files
                                  └─ /api/* -> backend :3001
                      backend ──SSL──> Azure PostgreSQL (B1ms, database "azdash")
                      backend ──private network──> AI VM :11434 (later, GPU)
```

## 1. Azure portal (one time)
1. **Account:** create an Azure free account (azure.microsoft.com/free). Add a budget alert:
   Cost Management → Budgets → e.g. 10 USD/month, email alert.
2. **Resource group:** `azdash-test`, region **Central India** (or the closest one offering the free sizes).
3. **Database:** search "Azure Database for PostgreSQL flexible servers" → Create.
   - Workload: *Development*; choose the **free tier** offer if shown, compute **Burstable B1ms**, storage 32 GB, PostgreSQL 16.
   - Authentication: PostgreSQL only. Admin user e.g. `azdashadmin`. Password: letters and digits only, 16+ characters.
   - Networking: **Public access (allowed IP addresses)**. Add no rules yet (step 5 adds the VM).
   - Create, then copy the **Server name** (`….postgres.database.azure.com`).
4. **VM:** search "Virtual machines" → Create → Azure virtual machine.
   - Image **Ubuntu Server 24.04 LTS**, size **B1s** (free), user `azureuser`, SSH key or password.
   - Inbound ports: **SSH (22), HTTP (80), HTTPS (443)**.
   - Create, then copy the **Public IP address**.
5. **Database firewall:** PostgreSQL server → Networking → *Add firewall rule* with the VM's public IP.

## 2. Domain and code
1. **DNS:** where the AZ Energy domain is managed, add an **A record**, e.g. `dashboard` → the VM's public IP.
   Wait until `nslookup dashboard.<your-domain>` returns that IP.
2. **GitHub token:** GitHub → Settings → Developer settings → Fine-grained tokens → Generate.
   Repositories: `az-dashboard-backend` and `az-dashboard-frontend`; permission **Contents: Read-only**.
3. **Push** both repositories to GitHub (backend `main`, frontend `E-1`), including this `deploy` folder.
4. From PowerShell on your PC:
   ```
   scp D:\AZES\dashboard\az-dashboard-backend\deploy\setup-app-vm.sh azureuser@<VM-IP>:~
   ssh azureuser@<VM-IP>
   bash setup-app-vm.sh
   ```
   It asks for the domain, your email, the GitHub token, the database server/user/password and a new super admin password.
   It takes 10–20 minutes on the small VM.
5. Open `https://dashboard.<your-domain>` and sign in.

**Updating after you push new code:** `ssh azureuser@<VM-IP>` then `bash /opt/azdash/backend/deploy/update.sh`.
**Backend log:** `sudo journalctl -u azdash-backend -f`.

If you loaded the sample villa data, change the password of `villa-admin@azenergy.local` (or deactivate it) – its test password is in the seed file.

## 3. AI model (GPU, not free)
Free trial subscriptions cannot create GPU VMs or raise GPU quota.
1. Subscription → **Upgrade** to pay-as-you-go (the remaining free credit and 12-month free services stay).
2. Quotas → Compute → region of the app VM → request **4 vCPUs** for **Standard NCASv3_T4 Family**.
3. Create a VM: Ubuntu 24.04, size **Standard_NC4as_T4_v3**, the **same virtual network** as the app VM,
   **Public IP: None**, no inbound ports. After creation: Extensions → add **NVIDIA GPU Driver Extension**.
4. From the app VM (the AI VM has no public IP):
   ```
   scp /opt/azdash/backend/deploy/setup-ai-vm.sh azureuser@<AI-VM-private-IP>:~
   ssh azureuser@<AI-VM-private-IP>
   MODEL=qwen3:14b bash setup-ai-vm.sh
   ```
5. On the app VM, set `AI_BASE_URL=http://<AI-VM-private-IP>:11434/v1` in `/opt/azdash/backend/.env`,
   then `sudo systemctl restart azdash-backend` and run `node scripts/ai-check.mjs <email> <password> http://127.0.0.1:3001`.
6. **Stop (deallocate) the AI VM when you are not testing** – it is billed per hour only while running.
