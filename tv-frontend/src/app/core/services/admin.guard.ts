import { inject } from '@angular/core';
import { Router } from '@angular/router';
import type { CanActivateFn } from '@angular/router';
import { AuthService } from './auth.service';

export const adminGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (auth.isAdmin()) return true;
  if (auth.isAuthenticated()) return router.parseUrl('/tv/ao-vivo');
  // Passa a URL original como redirectUri para o Keycloak redirecionar
  // o usuario de volta a esta página depois da autenticação.
  auth.login(state.url);
  return false; // navigation already happening via auth.login()
};
