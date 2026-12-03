import { Link } from 'react-router-dom';
import { ArrowLeftIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { legalConfig, TERMS_VERSION } from '@/shared/config/legal';

const copy = {
  fr: {
    notices: 'Mentions légales', terms: 'Conditions générales d’utilisation', privacy: 'Politique de confidentialité', back: 'Retour à Skaters', version: 'Version',
    missing: 'Information non renseignée par le responsable de cette instance.',
    incomplete: 'Les informations propres à cette instance sont incomplètes. Le responsable doit les renseigner et vérifier les documents applicables avant une ouverture au public.',
    labels: ['Responsable de l’instance et du traitement', 'Adresse', 'Contact', 'Responsable de publication', 'Immatriculation ou statut juridique, si applicable', 'Hébergeur et coordonnées', 'Autorité de contrôle compétente'],
    openSource: 'Skaters est un logiciel destiné à être installé sur des instances indépendantes. Le responsable de cette instance assure son exploitation, le choix des prestataires et la gestion des données. L’utilisation du logiciel ne signifie pas que son auteur héberge cette instance ou accède à ses données.',
    sections: [
      ['Objet du service', 'Skaters permet de découvrir des skateparks, de conserver un carnet de pratique et des trajets, et d’utiliser les fonctions sociales activées par le responsable de l’instance. Les fonctionnalités et leur disponibilité peuvent varier selon le déploiement.'],
      ['Compte et sécurité', 'Utilisez des informations exactes lorsque cela est nécessaire au fonctionnement de votre compte. Protégez vos identifiants et ne tentez pas d’accéder aux comptes ou données d’autrui. Le partage de position et les autres fonctions facultatives restent sous votre contrôle.'],
      ['Sécurité de la pratique', 'Le skateboard et les autres sports de glisse comportent des risques de blessure. Adaptez votre pratique à votre niveau, à l’état des équipements et aux conditions locales. Respectez les règles du lieu. Ne consultez pas votre appareil pendant un déplacement lorsque cela compromet votre sécurité.'],
      ['Exactitude des données', 'Les informations cartographiques, les itinéraires et les observations communautaires peuvent être incomplets, inexacts ou périmés. Vérifiez les conditions réelles et les restrictions d’accès. Une fiche ou un signalement ne constitue pas une garantie de sécurité ni une autorisation d’accès.'],
      ['Contributions et comportement', 'Publiez uniquement des informations que vous êtes autorisé à communiquer. N’utilisez pas le service pour harceler, suivre une personne sans autorisation, divulguer des données privées, usurper une identité, publier des contenus illicites ou perturber le fonctionnement de l’instance.'],
      ['Modération et accès', 'Le responsable peut retirer ou corriger des contributions inexactes ou contraires aux règles du service et restreindre un compte lorsque cela est nécessaire pour protéger les utilisateurs ou le service. Vous pouvez contacter le responsable pour demander une explication ou contester une décision. Les droits impératifs prévus par la loi restent applicables.'],
      ['Jeunes utilisateurs', 'Les comptes jeunes utilisent des fonctionnalités sociales restreintes. Un lien de confiance avec un adulte ne constitue pas, à lui seul, une vérification de l’autorité parentale. Le responsable doit définir les conditions d’inscription adaptées à la législation applicable avant d’autoriser ces comptes.'],
      ['Données et fin d’utilisation', 'Vous pouvez demander l’export de vos données et supprimer votre compte depuis le profil. Certaines contributions publiques peuvent être conservées sans rattachement au compte. Pour les autres traitements, consultez la politique de confidentialité et contactez le responsable de l’instance.'],
      ['Disponibilité et prestataires', 'Le service peut être interrompu pour des raisons techniques ou de maintenance. Les liens vers des services tiers sont facultatifs et leurs propres conditions s’appliquent lorsque vous les utilisez. Les présentes conditions ne limitent pas les droits ou recours auxquels vous ne pouvez légalement renoncer.'],
    ],
  },
  en: {
    notices: 'Legal notice', terms: 'Terms of use', privacy: 'Privacy policy', back: 'Back to Skaters', version: 'Version',
    missing: 'This information has not been supplied by the instance operator.',
    incomplete: 'Instance-specific information is incomplete. The operator must supply it and review the applicable documents before opening this instance to the public.',
    labels: ['Instance operator and data controller', 'Address', 'Contact', 'Publisher', 'Registration or legal status, where applicable', 'Hosting provider and contact details', 'Competent supervisory authority'],
    openSource: 'Skaters is software intended for independent self-hosted instances. This instance’s operator is responsible for running it, selecting providers and handling data. Using the software does not mean its author hosts this instance or has access to its data.',
    sections: [
      ['Service', 'Skaters lets you discover skateparks, keep a practice log and saved rides, and use social features enabled by the instance operator. Features and availability may differ between deployments.'],
      ['Account and security', 'Provide accurate information where necessary for your account to function. Protect your credentials and do not attempt to access another person’s account or data. Location sharing and other optional features remain under your control.'],
      ['Physical safety', 'Skateboarding and other skating activities carry a risk of injury. Adapt your activity to your ability, equipment condition and local circumstances. Follow site rules. Do not use your device while moving if doing so compromises your safety.'],
      ['Data accuracy', 'Maps, directions and community observations may be incomplete, inaccurate or outdated. Check actual conditions and access restrictions. A listing or report is neither a safety guarantee nor permission to enter a site.'],
      ['Contributions and conduct', 'Only publish information you are entitled to share. Do not use the service to harass, track someone without permission, disclose private data, impersonate someone, publish unlawful material or disrupt the instance.'],
      ['Moderation and access', 'The operator may remove or correct inaccurate contributions or those that breach service rules, and restrict accounts where necessary to protect users or the service. Contact the operator to request an explanation or challenge a decision. Mandatory legal rights continue to apply.'],
      ['Younger users', 'Younger accounts have restricted social features. A trusted-adult pairing is not itself verification of parental authority. The operator must establish appropriate registration requirements under applicable law before enabling these accounts.'],
      ['Data and ending use', 'You can request a data export and delete your account from your profile. Some public contributions may remain without an account association. See the privacy policy and contact the instance operator about other processing.'],
      ['Availability and providers', 'The service may be interrupted for maintenance or technical reasons. External service links are optional and their own terms apply when you use them. These terms do not restrict rights or remedies that cannot lawfully be waived.'],
    ],
  },
} as const;

export default function LegalPage({ kind }: { kind: 'terms' | 'notices' }) {
  const { language } = useLocale();
  const text = copy[language === 'fr' ? 'fr' : 'en'];
  const fields = [legalConfig.operator, legalConfig.operatorAddress, legalConfig.contact, legalConfig.publisher, legalConfig.registration, legalConfig.host, legalConfig.authority];
  return <article aria-labelledby="legal-title" className="ds-container space-y-5">
    <header className="space-y-3">
      <Link to="/" className="ds-btn ds-btn-ghost"><ArrowLeftIcon className="size-4 shrink-0" aria-hidden="true" />{text.back}</Link>
      <h1 id="legal-title" className="ds-page-title">{text[kind]}</h1>
      {kind === 'terms' && <p className="ds-meta">{text.version} {TERMS_VERSION}</p>}
      <p className="ds-body-text">{text.openSource}</p>
    </header>
    {(!legalConfig.operator || !legalConfig.contact || !legalConfig.host || !legalConfig.operatorAddress) && <p className="ds-alert">{text.incomplete}</p>}
    {kind === 'notices' ? <dl className="ds-settings-group divide-y divide-border">
      {text.labels.map((label, index) => <div key={label} className="space-y-1 p-4"><dt className="ds-label">{label}</dt><dd className="whitespace-pre-line break-words text-sm text-ink-muted">{fields[index] || text.missing}</dd></div>)}
    </dl> : <div className="ds-settings-group">{text.sections.map(([title, body]) => <section key={title} className="space-y-2 p-4"><h2 className="ds-h2">{title}</h2><p className="text-sm leading-6 text-ink-muted">{body}</p></section>)}</div>}
    <nav aria-label={text.notices} className="flex flex-wrap gap-3 text-sm text-accent-text">
      <Link className="underline underline-offset-2" to="/privacy">{text.privacy}</Link>
      <Link className="underline underline-offset-2" to={kind === 'terms' ? '/legal' : '/terms'}>{kind === 'terms' ? text.notices : text.terms}</Link>
    </nav>
  </article>;
}
