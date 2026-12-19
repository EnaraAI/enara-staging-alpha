## Per-skill fit (seeds 1-2 only)

Chosen: shrinkage k = 500, minimum evidence 300 answers (best cross-seed held-out AUC).

| k | nMin | held-out AUC | log-lik / answer |
|---|---|---:|---:|
| defaults |  | 0.6855 | -0.6529 |
| 20 | 30 | 0.6851 | -0.6313 |
| 20 | 100 | 0.6852 | -0.6314 |
| 20 | 300 | 0.6862 | -0.6349 |
| 50 | 30 | 0.6860 | -0.6307 |
| 50 | 100 | 0.6860 | -0.6309 |
| 50 | 300 | 0.6868 | -0.6346 |
| 100 | 30 | 0.6867 | -0.6304 |
| 100 | 100 | 0.6868 | -0.6305 |
| 100 | 300 | 0.6873 | -0.6343 |
| 200 | 30 | 0.6876 | -0.6307 |
| 200 | 100 | 0.6876 | -0.6308 |
| 200 | 300 | 0.6881 | -0.6344 |
| 500 | 30 | 0.6880 | -0.6336 |
| 500 | 100 | 0.6880 | -0.6336 |
| 500 | 300 | 0.6883 | -0.6364 |

| Skill | answers | L0 | T | S | H (days) |
|---|---:|---:|---:|---:|---:|
| ar-l1.fail | 1061 | 0.217 | 0.2155 | 0.1 | 14.1368 |
| ar-l1.inna-sisters | 604 | 0.2 | 0.193 | 0.1 | 14.6594 |
| ar-l1.kana-sisters | 1144 | 0.2 | 0.2183 | 0.1 | 3.6946 |
| ar-l1.maful-bih | 724 | 0.2592 | 0.2006 | 0.1 | 4.1904 |
| ar-l1.main-idea | 560 | 0.2726 | 0.1423 | 0.1 | 4.4906 |
| ar-l1.mubtada-khabar-identify | 576 | 0.2535 | 0.191 | 0.1 | 8.6059 |
| ar-l1.mubtada-khabar-produce | 1303 | 0.2 | 0.1903 | 0.1 | 12.0588 |
| ar-l1.mudari-cases | 1069 | 0.3703 | 0.1545 | 0.1 | 4.7857 |
| ar-l1.naat | 315 | 0.2966 | 0.1483 | 0.1 | 9.1258 |
| ar-l1.number | 284 | 0.2 | 0.1 | 0.1 | 7 |
| ar-l1.pronouns | 629 | 0.2557 | 0.1947 | 0.1 | 5.8857 |
| ar-l1.singular-dual-plural | 1091 | 0.2343 | 0.2371 | 0.1 | 6.4857 |
| en-efl.comparatives | 338 | 0.2 | 0.1686 | 0.0879 | 19.3019 |
| en-efl.countable-uncountable | 1023 | 0.3679 | 0.1235 | 0.1 | 4.3132 |
| en-efl.going-to-future | 758 | 0.2603 | 0.1753 | 0.1 | 5.9455 |
| en-efl.modals-can-should | 235 | 0.2 | 0.1 | 0.1 | 7 |
| en-efl.past-simple-irregular-produce | 728 | 0.1555 | 0.1741 | 0.1 | 15.2997 |
| en-efl.past-simple-irregular-recognise | 1023 | 0.2672 | 0.2142 | 0.1 | 3.8094 |
| en-efl.past-simple-regular | 687 | 0.1566 | 0.1984 | 0.1 | 7 |
| en-efl.prepositions-time | 1187 | 0.2 | 0.3111 | 0.1 | 8.2313 |
| en-efl.present-continuous | 451 | 0.3186 | 0.1806 | 0.1 | 9.6083 |
| en-efl.present-perfect-intro | 741 | 0.2597 | 0.2015 | 0.1 | 5.8058 |
| en-efl.present-simple | 738 | 0.2596 | 0.1745 | 0.1 | 20.7108 |
| en-efl.question-forms | 1451 | 0.1256 | 0.2264 | 0.1 | 4.5829 |
| math.decimals-fractions | 1195 | 0.1647 | 0.2674 | 0.1 | 3.6512 |
| math.equations-one-step | 163 | 0.2 | 0.1 | 0.1 | 7 |
| math.equations-two-step | 485 | 0.2492 | 0.1985 | 0.1 | 4.6612 |
| math.fractions-add-subtract | 1007 | 0.2 | 0.1685 | 0.1 | 7.3341 |
| math.fractions-compare | 1354 | 0.1635 | 0.2242 | 0.1 | 3.531 |
| math.fractions-divide | 724 | 0.2592 | 0.2006 | 0.1 | 5.817 |
| math.fractions-equivalent | 693 | 0.2 | 0.1988 | 0.1 | 9.0331 |
| math.fractions-multiply | 1529 | 0.2377 | 0.2281 | 0.1 | 4.5509 |
| math.percentages | 636 | 0.256 | 0.1952 | 0.1 | 4.3407 |
| math.proportion | 266 | 0.2 | 0.1 | 0.1 | 7 |
| math.ratio | 393 | 0.2 | 0.1748 | 0.1 | 6.1198 |
| math.unit-rate | 915 | 0.2889 | 0.1129 | 0.1 | 3.9284 |
| sci-physics.acceleration | 548 | 0.2 | 0.1889 | 0.1 | 19.0267 |
| sci-physics.balanced-unbalanced | 641 | 0.2562 | 0.1576 | 0.1 | 10.9325 |
| sci-physics.distance-displacement | 552 | 0.2525 | 0.2049 | 0.1 | 4.9011 |
| sci-physics.distance-time-graphs | 1168 | 0.1475 | 0.3101 | 0.1 | 3.6739 |
| sci-physics.forces-push-pull | 1076 | 0.1659 | 0.2622 | 0.1 | 7.3414 |
| sci-physics.friction | 319 | 0.2097 | 0.1925 | 0.1 | 7 |
| sci-physics.newton-first-law | 1169 | 0.27 | 0.156 | 0.1 | 6.4747 |
| sci-physics.newton-second-law | 414 | 0.2453 | 0.177 | 0.1 | 8.3589 |
| sci-physics.newton-third-law | 687 | 0.2579 | 0.1984 | 0.1 | 4.2508 |
| sci-physics.speed-time-graphs | 1169 | 0.0949 | 0.2401 | 0.1 | 4.1983 |
| sci-physics.speed-velocity | 794 | 0.3534 | 0.2043 | 0.1 | 4.0854 |
| sci-physics.weight-mass | 823 | 0.2622 | 0.1778 | 0.1 | 4.0452 |