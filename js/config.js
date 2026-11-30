// Dados públicos do projeto Supabase. Não são segredos: a chave "anon"/"publishable" foi feita
// para ficar no navegador. Quem protege os dados são as regras de acesso (RLS) da tabela,
// que só deixam cada usuário ler e gravar a própria linha.
export const SUPABASE_URL = 'https://pzdeatnuyzaqevnhgunp.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_91_15jAWDT5d3YiElEnxwg_Hzj_vC7J';

// Depois de criar a sua conta, deixe false para ninguém mais conseguir se cadastrar pelo app.
export const CADASTRO_ABERTO = false;
