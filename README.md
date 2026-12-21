# RePlate AI

**Intelligent food rescue. Smarter spending. Less waste.**

![Status](https://img.shields.io/badge/Status-In%20Active%20Development-orange)
![AWS Amplify](https://img.shields.io/badge/AWS-Amplify-FF9900)
![Next.js](https://img.shields.io/badge/Next.js-000000)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1)

## Overview

RePlate AI is an intelligent food waste prevention and budget-aware meal optimization platform designed for college students.

The project aims to reduce preventable food waste and improve food affordability through adaptive meal planning, ingredient prioritization, and explainable decision-making.

## The Problem

College students often face limited grocery budgets, unpredictable schedules, and unused ingredients that expire before they can be consumed.

Traditional meal planning applications provide recipes but do not always adapt to changing inventory, financial constraints, and ingredient urgency.

## Proposed Solution

RePlate AI introduces an Adaptive Food Rescue Engine designed to optimize ingredient utilization while respecting individual budget and dietary constraints.

### Planned Features

- Smart ingredient inventory management
- Expiration urgency scoring
- Budget-constrained meal optimization
- Automatic adaptive meal replanning
- Explainable agent recommendations
- Food waste and savings analytics
- Interactive guest demonstration

## Technology Stack

| Technology | Purpose |
|---|---|
| AWS Amplify Gen 3 | Full-stack cloud infrastructure |
| Next.js | Web application framework |
| TypeScript | Application logic and optimization |
| PostgreSQL | Relational data management |
| Docker | Local backend development |
| AWS Agent Toolkit | AWS-guided development |
| Kiro | AI-assisted software engineering |
| Amazon Bedrock | Planned optional AI enhancement |

## AWS Integration

RePlate AI is being developed using the AWS Agent Toolkit and its Amplify skill to guide architecture, backend configuration, implementation, and deployment.

The application is designed around Amplify-managed infrastructure, authentication, and database capabilities.

## Technical Documentation

- [Database and security testing](docs/database-testing.md) — migration inventory, verified security and functional results, and known testing limitations from the local Phase 2 verification.

## Development Roadmap

- [x] Product research and problem definition
- [x] Technical architecture design
- [x] AWS development environment configuration
- [x] Amplify Gen 3 full-stack initialization
- [x] Next.js and TypeScript scaffolding
- [x] Database schema and authentication
- [ ] Adaptive Food Rescue Engine
- [ ] Interactive dashboard
- [ ] Impact analytics
- [ ] Application testing
- [ ] AWS Amplify deployment

## Project Status

RePlate AI is currently in active development.

Local database and authentication implementation is complete: eight SQL migrations have been successfully applied, defining seven relational database tables with owner-scoped row-level security.

Local testing has verified authentication, cross-user data isolation, input validation, and atomic inventory transactions, including ledger write-path enforcement and account deletion cascades.

The Adaptive Food Rescue Engine optimization logic, the user interface, and impact analytics are under development. Cloud deployment is pending.

## Hackathon

Developed for the AWS Amplify Your Ideas Hackathon under the Social Good category.

## Author

Sai Ananya Chintalapati

## License

This project is licensed under the MIT License.
See the [LICENSE](LICENSE) file for details.