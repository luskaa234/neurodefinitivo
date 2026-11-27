# Login seguro: como publicar

Esta versão corrige a falha em que **qualquer pessoa, sem login, conseguia ler
as senhas de todos os usuários e os prontuários** direto do banco.

## O que muda

- **Login:** a senha é conferida no Supabase Auth, no servidor, e fica guardada
  embaralhada. Ela não vai mais para o navegador e ninguém consegue vê-la, nem o admin.
- **Banco:** quem não está logado não vê nada.
  - A equipe vê os dados da clínica.
  - Prontuários e avaliações ficam só com admin e médico.
  - A tabela de valores fica só com o admin.
  - O paciente vê só os próprios dados.
  - Ninguém se promove a administrador sozinho.
- **Rotas do servidor:** as rotas de configurações e de avisos no celular agora
  exigem login. Antes, qualquer pessoa conseguia mudar as configurações e
  disparar avisos.
- **Tela de usuários:**
  - Criar usuário, trocar senha ou e-mail e excluir passam pelo servidor.
  - "Ver senha" saiu.
  - "Entrar como" continua só para o admin.
- **"Lembrar de mim":** agora guarda só o e-mail. A senha não fica mais salva no aparelho.

Os usuários continuam entrando com **o mesmo e-mail e a mesma senha** de antes.

## Passo a passo

Faça num horário calmo. O sistema não fica fora do ar.

1. **Vercel: confira a chave do servidor.**
   - No projeto, vá em *Settings → Environment Variables*.
   - Confira se existe `SUPABASE_SERVICE_ROLE_KEY`.
   - Se não existir, copie a chave *service_role* em Supabase → *Project Settings → API Keys* e cadastre na Vercel.
   - Não mande essa chave para ninguém.
2. **Supabase: desligue o cadastro aberto.**
   - Vá em *Authentication → Sign In / Providers → Email*.
   - Desligue *Allow new users to sign up*.
   - Os usuários continuam sendo criados pela tela de Usuários do sistema.
3. **Supabase: rode a parte 1.**
   - Vá em *SQL Editor*, cole todo o arquivo `supabase/seguranca_1_login.sql` e clique em *Run*.
   - O resultado mostra quantos logins foram **criados**, quantos **já tinham** login e quantos estão **sem senha**.
   - Isso não quebra nada: o sistema antigo continua funcionando.
4. **Publique a versão nova.**
   - Junte o pull request no GitHub; a Vercel publica sozinha.
   - Entre no sistema com o seu usuário e confira se abre normalmente.
5. **Supabase: rode a parte 2.**
   - No SQL Editor, cole todo o arquivo `supabase/seguranca_2_trancar.sql` e clique em *Run*.
   - Ela apaga as senhas abertas e tranca o banco.
   - Se der erro, nada é alterado. Mande a mensagem de erro.
6. **Confira.**
   - Entre de novo no sistema e abra Agenda, Pacientes e Prontuários.
   - Saia e entre com um usuário de cada perfil, se puder.
7. **Troque as senhas.**
   - As senhas antigas ficaram expostas, então o ideal é cada pessoa trocar a sua em *Meu Perfil → Alterar senha*.
   - Comece pelo admin.

## Se algo der errado

- **Depois do passo 4, ninguém entra.**
  - A parte 1 não foi rodada, ou falta a chave do passo 1.
  - Rode a parte 1 de novo; ela pode ser repetida sem problema.
- **Um usuário não entra.**
  - Ele não tinha senha cadastrada.
  - Em *Usuários → Editar*, defina uma senha para ele.
- **Depois do passo 5, alguma tela ficou vazia.**
  - O perfil daquele usuário não tem permissão para aqueles dados.
  - Avise qual tela e qual perfil.
