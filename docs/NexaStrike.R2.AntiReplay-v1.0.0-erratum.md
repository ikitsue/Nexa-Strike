# Erratum documentaire — NexaStrike.R2.AntiReplay v1.0.0

- **Date :** 2026-12-03
- **Statut :** proposition documentaire, non approuvée
- **Portée :** précisions normatives ciblées R37, R38 et R39

Cet erratum complète le corpus NexaStrike.R2.AntiReplay v0.1.0 à v1.0.0.
Il ne crée pas de nouvelle version majeure ou mineure et ne remplace aucune
exigence antérieure. Il précise uniquement les trois points ci-dessous.

## R37 — État global `COMMITTED`

`COMMITTED` est exclusivement un état global de l’opération. Il exige des
reçus durables, récupérables et vérifiables de tous les participants requis
par la définition immuable de l’opération. L’état d’application d’un seul
participant ne vaut pas confirmation globale. Tant qu’un reçu requis manque
ou est ambigu, l’opération reste `APPLYING` ou `IN_DOUBT`; elle ne peut pas
être déclarée `COMMITTED`.

## R38 — Conservation des décisions commises

Une décision annoncée comme commise ne peut être perdue lors d’un failover,
d’une restauration ou d’une réintégration. Toute preuve de perte, de recul,
de divergence ou d’impossibilité de récupérer une telle décision entraîne
la quarantaine de l’autorité et interdit ses décisions jusqu’à réconciliation
vérifiée. Une configuration incapable de garantir cette propriété ne peut
pas annoncer la décision comme commise.

## R39 — Fencing et révocation au point d’effet

Pour une cible idempotente, le contrôle du fencing et de la révocation doit
être effectué et imposé par la cible au point où l’effet est appliqué ou
commité, atomiquement avec la déduplication de l’`effectId`. Un contrôle
effectué uniquement par l’adaptateur avant l’appel à la cible ne satisfait
pas cette exigence.

---

Cet erratum ne démontre aucune garantie opérationnelle, ne lève aucune
réserve et ne vaut ni approbation fonctionnelle ni autorisation d’exécution.
Le propriétaire reste l’unique approbateur fonctionnel et décideur du
planning.
