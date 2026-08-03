const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");

function loadEnv() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;

  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!match) continue;

    const key = match[1];
    const value = match[2].replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

async function main() {
  loadEnv();

  const query = process.argv.slice(2).join(" ").trim();
  if (!query) {
    console.error("Uso: node scripts/activate-user.js email@dominio.com");
    console.error('Ou:  node scripts/activate-user.js "Nome do usuário"');
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    console.error("Configure NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY no .env.");
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const isEmail = query.includes("@");
  const lookup = supabase
    .from("users")
    .select("id,name,email,role,is_active")
    .limit(10);

  const { data: users, error: lookupError } = isEmail
    ? await lookup.ilike("email", query)
    : await lookup.ilike("name", `%${query}%`);

  if (lookupError) throw lookupError;
  if (!users?.length) {
    console.error(`Nenhum usuário encontrado para: ${query}`);
    process.exit(1);
  }

  if (users.length > 1) {
    console.table(users);
    console.error("Mais de um usuário encontrado. Use o email exato.");
    process.exit(1);
  }

  const user = users[0];
  if (user.is_active === true) {
    console.log("Usuário já está ativo:");
    console.table([user]);
    return;
  }

  const { data: updated, error: updateError } = await supabase
    .from("users")
    .update({ is_active: true })
    .eq("id", user.id)
    .select("id,name,email,role,is_active")
    .single();

  if (updateError) throw updateError;

  console.log("Usuário ativado:");
  console.table([updated]);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(1);
});
