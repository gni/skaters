import { getAppLanguage } from '../i18n/locale';
import { messages } from '../i18n/messages';

const frenchDetails: ReadonlyMap<string, string> = new Map([
    ["A park already exists or is awaiting review at this location", "Un skatepark existe déjà à cet emplacement ou une proposition est en cours de validation."],
    ["Choose a password different from your current password", "Choisissez un mot de passe différent de votre mot de passe actuel."],
    ["Choose a username in your profile before claiming a pairing code", "Choisissez un nom d'utilisateur dans votre profil avant de saisir un code de liaison."],
    ["Current password is incorrect", "Le mot de passe actuel est incorrect."],
    ["Daily submission limit reached", "La limite quotidienne de propositions est atteinte."],
    ["Guardian account unavailable", "Le compte du responsable est indisponible."],
    ["Guardian changed or unavailable. Check your link and try again", "Le responsable a changé ou son compte est indisponible. Vérifiez votre lien et réessayez."],
    ["Guardian username changed. Refresh and check the account again", "Le nom d'utilisateur du responsable a changé. Actualisez la page et vérifiez de nouveau le compte."],
    ["Invalid or expired password reset code", "Le code de réinitialisation du mot de passe est invalide ou expiré."],
    ["Invalid or expired verification token", "Le code de vérification est invalide ou expiré."],
    ["Invalid or expired email change code", "Le code de changement d’adresse e-mail est invalide ou expiré."],
    ["Email change could not be completed", "Le changement d’adresse e-mail n’a pas pu aboutir. Choisissez une autre adresse ou réessayez ultérieurement."],
    ["Choose a different email address", "Choisissez une autre adresse e-mail."],
    ["Email change unavailable", "Le changement d’adresse e-mail est indisponible."],
    ["Email change delivery is unavailable", "L’envoi du code de changement d’adresse est indisponible."],
    ["Live location is unavailable for younger accounts", "Le partage de position en direct n'est pas disponible pour les comptes jeunes."],
    ["Meetup pins are only available with eligible accepted friends.", "Les repères de rendez-vous ne sont disponibles qu'avec les amis dont le compte permet cette fonctionnalité."],
    ["Meetup pins require two eligible accounts.", "Les deux comptes doivent être autorisés à utiliser les repères de rendez-vous."],
    ["No matching pending request. Refresh and try again", "Aucune demande en attente ne correspond. Actualisez la page et réessayez."],
    ["No pending park without check-ins found", "Aucun skatepark en attente de validation et sans visite enregistrée n'a été trouvé."],
    ["Only a guardian account can enter a pairing code", "Seul un compte de responsable peut saisir un code de liaison."],
    ["Only a younger skater can create a pairing code", "Seul un jeune skateur peut créer un code de liaison."],
    ["Only the skater can confirm a guardian", "Seul le skateur peut confirmer le lien avec un responsable."],
    ["Only the skater can share a check-in", "Seul le skateur peut partager sa visite."],
    ["Password reset email is unavailable", "L'envoi d'e-mails de réinitialisation du mot de passe est indisponible."],
    ["Provide all four map bounds with south no greater than north", "Renseignez les quatre limites de la carte. La limite sud ne doit pas dépasser la limite nord."],
    ["Public registration is closed", "Les inscriptions publiques sont fermées."],
    ["Recent check-in not found", "Aucune visite récente n'a été trouvée."],
    ["Remove the existing guardian or request first", "Supprimez d'abord le lien ou la demande en cours."],
    ["Ride not found", "Sortie introuvable."],
    ["Sign in to change your password", "Connectez-vous pour modifier votre mot de passe."],
    ["Sign in to check your email verification status", "Connectez-vous pour vérifier l'état de validation de votre adresse e-mail."],
    ["Sign in to revoke all sessions", "Connectez-vous pour fermer toutes vos sessions."],
    ["Skatepark not found", "Skatepark introuvable."],
    ["That password is too common. Choose a different one.", "Ce mot de passe est trop courant. Choisissez-en un autre."],
    ["This account has reached its saved ride limit.", "Ce compte a atteint la limite de sorties enregistrées."],
    ["This park is too far from your last check-in for the time that has passed. Try again later.", "Ce skatepark est trop éloigné de votre dernière visite compte tenu du temps écoulé. Réessayez plus tard."],
    ["Username already taken", "Ce nom d'utilisateur est déjà utilisé."],
    ["Verified skatepark not found", "Skatepark validé introuvable."],
    ["You already have a correction awaiting review for this park", "Vous avez déjà un signalement en attente pour ce skatepark."],
    ["Too many park corrections awaiting review", "Vous avez trop de signalements en attente de traitement."],
    ["Park correction not found", "Signalement introuvable ou déjà traité."],
    ["Park correction is no longer available", "Ce signalement n’est plus disponible."],
    ["Park metadata changed since this correction was reported", "La fiche du skatepark a changé depuis ce signalement."],
    ["Correction does not match the reported category", "La correction ne correspond pas au type de signalement."],
    ["Choose a correction that changes the listing", "Choisissez une correction qui modifie la fiche."],
    ["This park is closed or marked as a duplicate", "Ce skatepark est indiqué comme fermé ou en double."],
    ["Wait at least 5 minutes after your last check-in before trying again.", "Attendez au moins 5 minutes après votre dernière visite avant de réessayer."],
    ["You are already sharing your location with this user.", "Vous partagez déjà votre position avec ce compte."],
    ["You are not friends with this user.", "Ce compte ne figure pas parmi vos amis."],
    ["You have too many skatepark submissions awaiting review", "Vous avez trop de propositions de skateparks en attente de validation."],
    ["You must be within 150 meters of the park to check in", "Vous devez être à 150 mètres ou moins du skatepark pour enregistrer votre visite."],
    ["Your GPS reading is not accurate enough to check in. Move to an open area and try again.", "Votre position GPS n'est pas assez précise pour enregistrer votre visite. Déplacez-vous vers un endroit dégagé et réessayez."],
    ["Youth registration is closed", "Les inscriptions des comptes jeunes sont fermées."],
    ["skatepark not found", "Skatepark introuvable."],
    ["User not found", "Compte introuvable."],
    ["Sign in to verify your email", "Connectez-vous pour vérifier votre adresse e-mail."],
    ["Friend request not found or not addressed to you", "Cette demande d'amitié est introuvable ou ne vous est pas adressée."],
    ["Routing is temporarily unavailable.", "Le calcul d'itinéraire est momentanément indisponible."],
    ["In-app directions are limited to a 50 km radius from your departure point. Choose a closer departure point.", "Cette destination est trop éloignée. Le calcul d’itinéraire est limité à un rayon de 50 km autour du départ. Choisissez un départ plus proche."],
    ["This trip is too long for in-map directions.", "Cette destination est trop éloignée pour le calcul d’itinéraire dans l’application."],
    ["This trip is too long for in-map directions. Try Google Maps.", "Cette destination est trop éloignée pour le calcul d’itinéraire dans l’application. Utilisez Google Maps."],
    ["Younger accounts use private guardian pairing", "Les comptes jeunes utilisent des liens privés avec leurs responsables."],
    ["Friendship already exists or is pending", "Vous êtes déjà amis ou une demande est en attente."],
    ["Invalid, used or expired pairing code", "Ce code est invalide, déjà utilisé ou expiré."],
    ["Pairing not found", "Lien introuvable."],
    ["This meetup pin is no longer available.", "Ce repère de rendez-vous n'est plus disponible."],
    ["This meetup pin changed. Request directions again.", "Ce repère de rendez-vous a changé. Relancez le calcul de l'itinéraire."],
    ["Email or username already registered", "Cette adresse e-mail ou ce nom d'utilisateur est déjà utilisé."],
    ["Incorrect email or password", "Adresse e-mail ou mot de passe incorrect."],
    ["Verification email is unavailable", "L'envoi du code de vérification est indisponible."],
    ["Sign in again to change your password", "Reconnectez-vous pour modifier votre mot de passe."],
    ["Could not validate credentials", "Impossible de vérifier votre session."],
    ["Password service is busy. Try again shortly.", "Le service de gestion des mots de passe est occupé. Réessayez dans un instant."],
    ["The user doesn't have enough privileges", "Vous n'avez pas les autorisations nécessaires."],
    ["Too many attempts. Try again later.", "Trop de tentatives. Réessayez plus tard."],
    ["Please wait a moment before trying another route.", "Attendez un instant avant de demander un autre itinéraire."],
    ["Choose a username in your profile before sending a friend request", "Choisissez un nom d'utilisateur dans votre profil avant d'envoyer une demande d'amitié."],
    ["Cannot add yourself as a friend", "Vous ne pouvez pas vous ajouter à vos propres amis."],
    ["You have too many pending outgoing friend requests", "Vous avez trop de demandes d'amitié envoyées en attente."],
    ["Cannot block your own account", "Vous ne pouvez pas bloquer votre propre compte."],
    ["Friend request no longer exists", "Cette demande d'amitié n'existe plus."],
    ["Friendship or request not found", "Cette relation d'amitié ou cette demande n'est plus disponible. Actualisez la page et réessayez."],
]);

export function rateLimitMessage(delay: number | null): string {
    const language = getAppLanguage();
    const text = messages[language];
    if (delay === null) return text.rateLimitReached;
    const unit = delay >= 3600000 ? 'hour' : delay >= 60000 ? 'minute' : 'second';
    const divisor = unit === 'hour' ? 3600000 : unit === 'minute' ? 60000 : 1000;
    const duration = new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(Math.ceil(delay / divisor));
    return text.rateLimitWait.replace('{duration}', () => duration);
}

export function localizeApiError(status: number, detail: string): string {
    if (getAppLanguage() !== 'fr') return detail;
    const known = frenchDetails.get(detail);
    if (known) return known;
    switch (status) {
        case 400:
        case 422: return 'Vérifiez les informations saisies, puis réessayez.';
        case 401: return 'Connectez-vous pour continuer.';
        case 403: return 'Vous n\'avez pas les autorisations nécessaires.';
        case 404: return 'L\'élément demandé est introuvable.';
        case 409: return 'Cet élément a changé. Actualisez la page, puis réessayez.';
        case 429: return 'Trop de tentatives. Réessayez plus tard.';
        default: return 'Impossible de terminer cette action. Réessayez plus tard.';
    }
}
